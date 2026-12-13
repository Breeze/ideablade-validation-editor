// The rules in plain English, for File → Print Rules and the HTML / PDF exports (rules-html.ts renders them). Each
// rule becomes a statement in RuleSpeak style ("Date of birth must be on or before today", "… only if Country is
// 'US'"), with its message and its error key, which serves as the rule's ID. The open maps are read the way the
// checks see them: merged as the library merges several metadata maps (mergeDocs), each model type shown once, under
// the first map that has it.
//
// Some rules can't be put into words: an `expression`, or a validator of the application's own. For those the
// statement is the rule's `$comment`, else its message, and the expression is shown as code.

import { BUILT_IN_VALIDATORS, OPERATORS, type ValidatorInfo } from './catalog';
import {
  type Json,
  type JsonObject,
  type MetadataDoc,
  type RuleEntry,
  type RuleItem,
  type RuleObject,
  isGroup,
  isPlainObject,
  mergeDocs,
  modelKeys,
} from './doc';
import { analyzeRegex } from './regex';
import type { ValueKind } from './sources';

/** A condition in words where it can be put into words; the expression itself always. */
export interface ConditionText {
  /** "Country is 'US'"; undefined when the expression is more than comparisons of properties and values. */
  text?: string;
  code: string;
}

export interface RuleStatement {
  /** The rule as a sentence, without the condition: "Date of birth must be a valid date." */
  sentence: string;
  /** The validator's name: `range`, `expression`, an application validator. */
  validator: string;
  /** The error key, which is the rule's ID: `range_dateOfBirth`, `expression_ADDRESS_REQUIRED`. */
  key: string;
  /** Instead of the key, for a validator that names its errors itself (`breeze`). */
  keyNote?: string;
  /** The metadata's `id`, where it has one. */
  id?: string;
  /** The message the user sees, placeholders filled in where they're known; undefined: the validator's own. */
  message?: string;
  group?: string;
  condition?: ConditionText;
  async?: boolean;
  /** For a model-level rule: the properties its errors are about, by display name. */
  propertyNames?: string[];
  /** Code that couldn't be put into words: an expression, a pattern. */
  code?: string;
  /** A pattern, read step by step (the regular expression panel's explanation). */
  steps?: { raw: string; explanation: string }[];
  comment?: string[];
  /** Words could not describe it: the sentence is its comment or message. */
  opaque?: boolean;
}

export interface PropertyReport {
  name: string;
  /** The metadata's `displayName`, if it sets one: the property's own, else the one it inherits (`from`, `extends`). */
  displayName?: string;
  /** The name rules are stated with: the display name, else the property name in words ("Date of birth"). */
  subject: string;
  required?: boolean;
  minLength?: number;
  maxLength?: number;
  from?: string;
  /** "Also has the rules of Last name on Person." */
  fromText?: string;
  comment?: string[];
  rules: RuleStatement[];
}

export interface ModelReport {
  name: string;
  comment?: string[];
  extends?: string;
  /** "Everything that applies to a person also applies to an employee." */
  extendsText?: string;
  condition?: ConditionText;
  /** The other maps that have rules for this model type too (the library merges them). */
  alsoIn: string[];
  rules: RuleStatement[];
  properties: PropertyReport[];
}

export interface MapReport {
  label: string;
  comment?: string[];
  models: ModelReport[];
}

export interface RulesReport {
  /** The global rules from every map's settings: model-level rules for every model type. */
  global: { rules: RuleStatement[]; comment?: string[]; sources: string[] };
  maps: MapReport[];
  modelCount: number;
  ruleCount: number;
}

export interface ReportOptions {
  /** The kind of value a property holds, from the model sources, for words like "on or after" instead of "at least". */
  kindOf?: (modelType: string, propertyName: string) => ValueKind | undefined;
  /** Every validator the editor knows (validatorCatalog), for the application's validators' descriptions. */
  validators?: readonly ValidatorInfo[];
}

// ---------------------------------------------------------------- words

/** "dateOfBirth" → "Date of birth", "zipcode" → "Zipcode", "stateId" → "State ID". */
export function humanize(name: string): string {
  const words = name
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .trim()
    .split(/\s+/)
    .map((w, i) => (/^id$/i.test(w) ? 'ID' : /^[A-Z\d]+$/.test(w) && w.length > 1 ? w : i === 0 ? w : w.toLowerCase()));
  const text = words.join(' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A model type as a noun: "StaffingResource" → "staffing resource". */
export function modelNoun(name: string): string {
  return humanize(name)
    .split(' ')
    .map((w) => (/^[A-Z\d]+$/.test(w) && w.length > 1 ? w : w.toLowerCase()))
    .join(' ');
}

/** "a staffing resource", "an address". */
export function withArticle(noun: string): string {
  return `${/^[aeiou]/i.test(noun) ? 'an' : 'a'} ${noun}`;
}

/** "a, b or c". */
function list(items: readonly string[], last = 'or'): string {
  return items.length > 1 ? `${items.slice(0, -1).join(', ')} ${last} ${items[items.length - 1]}` : (items[0] ?? '');
}

function comment(value: unknown): string[] | undefined {
  if (typeof value === 'string') return value.trim() ? [value] : undefined;
  if (Array.isArray(value)) {
    const parts = value.filter((v): v is string => typeof v === 'string' && !!v.trim());
    return parts.length ? parts : undefined;
  }
  return undefined;
}

const UNITS: Record<string, [string, string]> = {
  y: ['year', 'years'],
  M: ['month', 'months'],
  w: ['week', 'weeks'],
  d: ['day', 'days'],
  h: ['hour', 'hours'],
  m: ['minute', 'minutes'],
  s: ['second', 'seconds'],
};

/** Whether a range bound is a date: a relative one (`now-18y`, `today`) or a date string. */
function isDateBound(bound: Json | undefined): boolean {
  return typeof bound === 'string' && (/^(now|today)([+-]\d+[yMwdhm]?)?$/.test(bound.trim()) || /^\d{4}-\d{2}-\d{2}/.test(bound.trim()));
}

/**
 * A range bound in words: `today-123y` → "123 years before today", `now-18y` → "18 years ago", `year+1` → "next
 * year", numbers and dates as they are.
 */
export function boundText(bound: Json | undefined): string {
  if (typeof bound === 'number') return String(bound);
  if (typeof bound !== 'string') return JSON.stringify(bound);
  const text = bound.trim();
  const relative = /^(now|today)(?:([+-])(\d+)([yMwdhm]?))?$/.exec(text);
  if (relative) {
    const [, base, sign, amount, unit] = relative;
    if (!sign || Number(amount) === 0) return base;
    const [one, many] = UNITS[unit || 'y'];
    const span = `${amount} ${Number(amount) === 1 ? one : many}`;
    if (base === 'now') return sign === '-' ? `${span} ago` : `${span} from now`;
    return sign === '-' ? `${span} before today` : `${span} after today`;
  }
  const year = /^year(?:([+-])(\d+))?$/.exec(text);
  if (year) {
    const [, sign, amount] = year;
    if (!sign || Number(amount) === 0) return 'the current year';
    if (Number(amount) === 1) return sign === '+' ? 'next year' : 'last year';
    return `the year ${amount} years ${sign === '+' ? 'from now' : 'ago'}`;
  }
  return text;
}

// ---------------------------------------------------------------- conditions

type Token = { kind: 'op' | 'name' | 'string' | 'number' | 'paren' | 'duration'; text: string };

function tokenize(expression: string): Token[] | undefined {
  const tokens: Token[] = [];
  const re = /\s*(?:(===|!==|==|!=|<=|>=|&&|\|\||[<>!])|([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)|('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")|([+-]\s*\d[\d_]*[yMwdhms](?![\w$]))|(-?\d+(?:\.\d+)?)|([()]))/y;
  let index = 0;
  const source = expression.trim();
  while (index < source.length) {
    re.lastIndex = index;
    const m = re.exec(source);
    if (!m) return undefined;
    index = re.lastIndex;
    if (m[1]) tokens.push({ kind: 'op', text: m[1] });
    else if (m[2]) tokens.push({ kind: 'name', text: m[2] });
    else if (m[3]) tokens.push({ kind: 'string', text: m[3] });
    else if (m[4]) tokens.push({ kind: 'duration', text: m[4].replace(/\s+/g, '') });
    else if (m[5]) tokens.push({ kind: 'number', text: m[5] });
    else if (m[6]) tokens.push({ kind: 'paren', text: m[6] });
    // Trailing whitespace matched nothing else.
    else if (index >= source.length) break;
    else return undefined;
  }
  return tokens;
}

type Node =
  /** `moved`: a date plus or minus a duration, "Date of birth plus 18 years". */
  | { type: 'value'; text: string; empty?: boolean; flag?: boolean; moved?: boolean }
  | { type: 'not'; operand: Node }
  | { type: 'compare'; op: string; left: Node; right: Node }
  | { type: 'logic'; op: '&&' | '||'; left: Node; right: Node };

/**
 * A condition in words, for one made of comparisons of properties and values joined with &&, || and !:
 * `model.country === 'US' && !model.isTerminated` → "Country is 'US' and Is terminated is not set". A property plus or
 * minus a duration is a date: `model.hireDate >= model.dateOfBirth + 18y` → "Hire date is on or after Date of birth
 * plus 18 years". Undefined for anything else (calls, other arithmetic, store(), arrow functions), shown as code.
 */
export function conditionText(expression: string, subjectOf: (property: string) => string = humanize): string | undefined {
  const tokens = tokenize(expression);
  if (!tokens?.length) return undefined;
  let pos = 0;
  const peek = () => tokens[pos];
  const fail = (): never => {
    throw new Error('not a simple condition');
  };

  const primary = (): Node => {
    const t = tokens[pos++] ?? fail();
    if (t.kind === 'paren' && t.text === '(') {
      const inner = or();
      if (tokens[pos++]?.text !== ')') fail();
      return inner;
    }
    if (t.kind === 'op' && t.text === '!') return { type: 'not', operand: primary() };
    if (t.kind === 'string') return { type: 'value', text: `'${t.text.slice(1, -1)}'` };
    if (t.kind === 'number') return { type: 'value', text: t.text };
    if (t.kind === 'name') {
      if (t.text === 'null' || t.text === 'undefined') return { type: 'value', text: 'empty', empty: true };
      if (t.text === 'true' || t.text === 'false') return { type: 'value', text: t.text, flag: true };
      if (t.text === 'value') return moved({ type: 'value', text: 'the value' });
      if (t.text === 'isServer') return { type: 'value', text: 'it is checked on the server', flag: true };
      if (t.text === 'isClient') return { type: 'value', text: 'it is checked in the browser', flag: true };
      const property = /^model\.([A-Za-z_$][\w$]*)$/.exec(t.text);
      if (property) return moved({ type: 'value', text: subjectOf(property[1]) });
    }
    return fail();
  };
  /** `model.dateOfBirth + 18y`: the value, then a duration. */
  const moved = (value: Node & { type: 'value' }): Node => {
    const t = peek();
    if (t?.kind !== 'duration') return value;
    pos++;
    const [, sign, amount, unit] = /^([+-])(\d[\d_]*)(\w)$/.exec(t.text)!;
    const [one, many] = UNITS[unit];
    const n = amount.replace(/_/g, '');
    return { type: 'value', text: `${value.text} ${sign === '+' ? 'plus' : 'minus'} ${n} ${Number(n) === 1 ? one : many}`, moved: true };
  };
  const compare = (): Node => {
    const left = primary();
    const t = peek();
    if (t?.kind === 'op' && OPERATORS.includes(t.text)) {
      pos++;
      return { type: 'compare', op: t.text, left, right: primary() };
    }
    return left;
  };
  const and = (): Node => {
    let left = compare();
    while (peek()?.text === '&&') {
      pos++;
      left = { type: 'logic', op: '&&', left, right: compare() };
    }
    return left;
  };
  const or = (): Node => {
    let left = and();
    while (peek()?.text === '||') {
      pos++;
      left = { type: 'logic', op: '||', left, right: and() };
    }
    return left;
  };

  const words = (node: Node, negated = false): string => {
    switch (node.type) {
      case 'value':
        if (node.moved) return fail(); // "Date of birth plus 18 years is set" says nothing useful
        if (node.flag) {
          if (node.text === 'true' || node.text === 'false') return negated ? `not ${node.text}` : node.text;
          return negated ? node.text.replace(' is ', ' is not ') : node.text;
        }
        return negated ? `${node.text} is not set` : `${node.text} is set`;
      case 'not':
        return words(node.operand, !negated);
      case 'logic': {
        // Not (a and b) is (not a) or (not b), which reads better than a "not" before brackets.
        const op = (node.op === '&&') !== negated ? 'and' : 'or';
        const side = (n: Node) => (n.type === 'logic' && n.op !== node.op ? `(${words(n, negated)})` : words(n, negated));
        return `${side(node.left)} ${op} ${side(node.right)}`;
      }
      case 'compare': {
        const { left, right } = node;
        let op = node.op.replace(/^(==|!=)=$/, '$1');
        if (negated) op = { '==': '!=', '!=': '==', '<': '>=', '<=': '>', '>': '<=', '>=': '<' }[op] ?? op;
        let l = left.type === 'value' ? left : undefined;
        let r = right.type === 'value' ? right : undefined;
        if (!l || !r) return fail();
        const dates = l.moved || r.moved;
        if (dates && (l.empty || r.empty || l.flag || r.flag)) return fail();
        if (l.moved && !r.moved) {
          // "Hire date is on or after Date of birth plus 18 years" reads better than the other way round.
          [l, r] = [r, l];
          op = { '<': '>', '<=': '>=', '>': '<', '>=': '<=' }[op] ?? op;
        }
        if (r.empty || l.empty) {
          const subject = r.empty ? l.text : r.text;
          if (op === '==') return `${subject} is empty`;
          if (op === '!=') return `${subject} is set`;
          return fail();
        }
        const verbs: Record<string, string> = {
          '==': 'is',
          '!=': 'is not',
          '<': 'is less than',
          '<=': 'is at most',
          '>': 'is more than',
          '>=': 'is at least',
        };
        const dateVerbs: Record<string, string> = {
          '==': 'is',
          '!=': 'is not',
          '<': 'is before',
          '<=': 'is on or before',
          '>': 'is after',
          '>=': 'is on or after',
        };
        return `${l.text} ${(dates ? dateVerbs : verbs)[op]} ${r.text}`;
      }
    }
  };

  try {
    const tree = or();
    if (pos !== tokens.length) return undefined;
    return words(tree);
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------- rules

/** The library's default messages (docs/validators.md), for the validators whose catalog entry doesn't have one. */
const DEFAULT_MESSAGES: Record<string, string> = {
  email: '%displayName% is not a valid email address',
  integer: '%displayName% must be an integer',
  date: '%displayName% must be a valid date',
  compare: '%displayName% is invalid',
  invalidValues: "'%value%' is not a valid value for %displayName%",
  validValues: "'%value%' is not a valid value for %displayName%",
  unique: '%displayName% must be unique',
};

const BUILT_IN = new Set(BUILT_IN_VALIDATORS.map((v) => v.name));

interface Subject {
  /** "Date of birth", or "A staffing resource" for a model-level rule. */
  text: string;
  modelType: string;
  /** Set for a property rule. */
  property?: string;
  /** The model's properties' display names, for compare's `other` and propertyNames. */
  displayOf: (property: string) => string;
  kind?: ValueKind;
}

/** The message with the placeholders that are known filled in: display name, property, model type, settings. */
function fillMessage(template: string, subject: Subject, validator: string, context: JsonObject): string {
  const values: Record<string, string> = {
    displayName: subject.property ? subject.text : modelNoun(subject.modelType),
    propertyName: subject.property ?? '',
    modelType: subject.modelType,
    validatorName: validator,
    value: '[value]',
  };
  if (context['minValue'] !== undefined) values['minValueText'] = boundText(context['minValue']);
  if (context['maxValue'] !== undefined) values['maxValueText'] = boundText(context['maxValue']);
  for (const [k, v] of Object.entries(context)) {
    if (k !== 'messageTemplate' && (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')) values[k] ??= String(v);
  }
  return template.replace(/%([\w.]+)%/g, (whole, name: string) => values[name] ?? whole);
}

const isDateKind = (subject: Subject, other?: string) =>
  subject.kind === 'date' || (subject.kind === undefined && /date$/i.test(subject.property ?? '') && (other === undefined || /date$/i.test(other)));

/** What a built-in validator requires, after "must": "be at least 0". Undefined for those that can't be put so. */
function predicate(validator: string, context: JsonObject, subject: Subject): { text: string; code?: string; steps?: RuleStatement['steps'] } | undefined {
  const flag = (key: string) => context[key] === true;
  switch (validator) {
    case 'required':
      if (flag('allowEmptyString')) return { text: 'be given (empty text counts as given)' };
      return { text: flag('trim') ? 'be given, and not be only spaces' : 'be given' };
    case 'minLength':
      return { text: `be at least ${context['minLength'] ?? '?'} characters long` };
    case 'maxLength':
      return { text: `be at most ${context['maxLength'] ?? '?'} characters long` };
    case 'email':
      return { text: 'be a valid email address' };
    case 'zipCode':
      return { text: 'be a U.S. ZIP code, such as 98101 or 98101-1234' };
    case 'phone':
      return { text: 'be a 10-digit U.S. phone number (punctuation allowed)' };
    case 'social':
      return { text: 'be a U.S. Social Security number, such as 123-45-6789 or 123456789' };
    case 'fein':
      return { text: 'be a U.S. Federal Employer Identification Number, such as 12-3456789' };
    case 'currency':
      return { text: 'be an amount of money, such as 1,234.56, -12 or $5.00' };
    case 'integer':
      return { text: 'be a whole number' };
    case 'date':
      return { text: flag('allowString') ? 'be a valid date (text holding a date counts)' : 'be a valid date' };
    case 'numeric': {
      const notes = [!flag('allowNegative') && 'not negative', !flag('allowLeadingZeros') && 'without leading zeros'].filter(Boolean);
      return { text: `be a ${flag('allowDecimals') ? 'number' : 'whole number'}${notes.length ? ` (${notes.join(', ')})` : ''}` };
    }
    case 'range':
    case 'numericRange':
    case 'dateRange': {
      const min = context['minValue'];
      const max = context['maxValue'];
      const has = (v: Json | undefined) => v !== undefined && v !== null && v !== '';
      const dates = validator === 'dateRange' || isDateBound(min) || isDateBound(max) || subject.kind === 'date';
      const exclusive = flag('exclusive');
      const low = has(min) ? (dates ? (exclusive ? 'after' : 'on or after') : exclusive ? 'more than' : 'at least') + ` ${boundText(min)}` : undefined;
      const high = has(max) ? (dates ? (exclusive ? 'before' : 'on or before') : exclusive ? 'less than' : 'at most') + ` ${boundText(max)}` : undefined;
      if (low && high) {
        return { text: !dates && !exclusive ? `be between ${boundText(min)} and ${boundText(max)}` : `be ${low} and ${high}` };
      }
      if (low || high) return { text: `be ${low ?? high}` };
      return { text: 'be in range (no bounds are set)' };
    }
    case 'compare': {
      const other = typeof context['other'] === 'string' ? context['other'] : undefined;
      const op = String(context['op'] ?? '==').replace(/^(==|!=)=$/, '$1');
      const otherName = other ? subject.displayOf(other) : 'the other value';
      const dates = isDateKind(subject, other);
      const verbs: Record<string, string> = dates
        ? { '==': 'be the same as', '!=': 'be different from', '<': 'be before', '<=': 'be on or before', '>': 'be after', '>=': 'be on or after' }
        : { '==': 'be the same as', '!=': 'be different from', '<': 'be less than', '<=': 'be at most', '>': 'be more than', '>=': 'be at least' };
      return { text: `${verbs[op] ?? `compare (${op}) with`} ${otherName}` };
    }
    case 'validValues':
    case 'invalidValues': {
      const values = Array.isArray(context['values']) ? context['values'] : [];
      const items = values.map((v) =>
        typeof v === 'string' && /^\/.*\/[a-z]*$/s.test(v) ? `text matching ${v}` : typeof v === 'string' ? `'${v}'` : JSON.stringify(v),
      );
      if (!items.length) return { text: validator === 'validValues' ? 'be one of the listed values (none are listed)' : 'not be one of the listed values (none are listed)' };
      return { text: `${validator === 'validValues' ? 'be one of' : 'not be'} ${list(items)}` };
    }
    case 'unique': {
      const noun = modelNoun(subject.modelType);
      return { text: `be unique: no two ${noun}s may have the same ${subject.text.toLowerCase()}${flag('ignoreCase') ? ' (ignoring upper and lower case)' : ''}` };
    }
    case 'pattern': {
      const pattern = typeof context['expression'] === 'string' ? context['expression'] : '';
      const flags = typeof context['flags'] === 'string' ? context['flags'] : '';
      const analysis = analyzeRegex(pattern, flags);
      const notes = [analysis.flags.includes('i') && 'ignoring upper and lower case', analysis.flags.includes('m') && 'line by line'].filter(Boolean);
      const steps = analysis.error ? undefined : analysis.steps.map((s) => ({ raw: s.raw, explanation: s.explanation }));
      const text = `match the pattern below${notes.length ? `, ${notes.join(' and ')}` : ''}${analysis.error ? ` (it doesn't parse: ${analysis.error.message})` : ''}`;
      return { text, code: pattern, steps };
    }
    case 'breeze':
      return { text: 'meet the rules Breeze takes from the data model, such as required fields, maximum lengths and data types' };
    default:
      return undefined;
  }
}

function errorKey(validator: string, group: string | undefined, subject: Subject, id: string | undefined): string {
  const name = group ? `${validator}_${group}` : validator;
  if (subject.property) return `${name}_${subject.property}`;
  return id ? `${name}_${id}` : name;
}

/** One rule as a statement. */
export function describeRule(
  rule: RuleItem,
  subject: Subject,
  options: { group?: string; groupComment?: string[]; validators?: readonly ValidatorInfo[] } = {},
): RuleStatement {
  const object: RuleObject = typeof rule === 'string' ? { validator: rule } : rule;
  const name = typeof object.validator === 'string' ? object.validator : '?';
  const context: JsonObject = isPlainObject(object.context) ? object.context : {};
  const id = typeof object.id === 'string' && object.id ? object.id : undefined;
  const info = options.validators?.find((v) => v.name === name) ?? BUILT_IN_VALIDATORS.find((v) => v.name === name);
  const template =
    typeof context['messageTemplate'] === 'string' ? context['messageTemplate'] : info?.defaultMessage ?? DEFAULT_MESSAGES[name];
  const message = template ? fillMessage(template, subject, name, context) : undefined;
  const comments = [...(options.groupComment ?? []), ...(comment(object.$comment) ?? [])];

  const statement: RuleStatement = {
    sentence: '',
    validator: name,
    key: errorKey(name, options.group, subject, id),
    id,
    message,
    group: options.group,
    async: object.async === true || undefined,
    comment: comments.length ? comments : undefined,
  };
  if (name === 'breeze') statement.keyNote = "Breeze's own keys, such as maxLength_name";
  if (typeof object.condition === 'string' && object.condition.trim()) {
    statement.condition = { code: object.condition, text: conditionText(object.condition, subject.displayOf) };
  }
  if (!subject.property && Array.isArray(object.propertyNames)) {
    statement.propertyNames = object.propertyNames.filter((p): p is string => typeof p === 'string').map(subject.displayOf);
  }

  // A built-in validator on the whole model (other than breeze) gets the model as its value: not something words like
  // "must be at least 0" describe.
  const fits = BUILT_IN.has(name) && name !== 'expression' && (!!subject.property || name === 'breeze');
  const words = fits ? predicate(name, context, subject) : undefined;
  if (words) {
    statement.sentence = `${subject.text} must ${words.text}.`;
    statement.code = words.code;
    statement.steps = words.steps;
    return statement;
  }

  // Can't be put into words: the comment says what it's for, else the message.
  statement.opaque = true;
  if (name === 'expression' && typeof context['expression'] === 'string') statement.code = context['expression'];
  // A default message such as '… is invalid' says nothing about the rule: only one written for it counts.
  const said = comment(object.$comment)?.[0] ?? (typeof context['messageTemplate'] === 'string' ? message : undefined);
  if (said) {
    statement.sentence = /[.!?]$/.test(said) ? said : `${said}.`;
    // The comment is the sentence; don't print it twice.
    if (comment(object.$comment)?.[0] === said) statement.comment = [...(options.groupComment ?? []), ...comment(object.$comment)!.slice(1)];
    if (!statement.comment?.length) statement.comment = undefined;
  } else if (name === 'expression') {
    statement.sentence = `${subject.text} must meet the expression below.`;
  } else if (BUILT_IN.has(name)) {
    statement.sentence = `${subject.text} must pass the check '${name}'.`;
  } else {
    statement.sentence = `${subject.text} must pass the application's own check '${name}'.`;
  }
  if (!BUILT_IN.has(name)) {
    const description = info && info.origin !== 'built-in' && !info.description.startsWith('Listed under') ? info.description : undefined;
    statement.comment = [...(statement.comment ?? []), `Checked by the application's own validator '${name}'.${description ? ` ${description}` : ''}`];
  }
  return statement;
}

/** A list of rules (with groups) as statements. */
function describeRules(rules: unknown, subject: Subject, validators: readonly ValidatorInfo[] | undefined): RuleStatement[] {
  if (!Array.isArray(rules)) return [];
  return (rules as RuleEntry[]).flatMap((rule) => {
    if (isGroup(rule)) {
      const inner = Array.isArray(rule.rules) ? rule.rules : [];
      return inner.map((v) => describeRule(v, subject, { group: rule.group, groupComment: comment(rule.$comment), validators }));
    }
    if (typeof rule === 'string' || isPlainObject(rule)) return [describeRule(rule as RuleItem, subject, { validators })];
    return [];
  });
}

/** The property `from` refers to: "Person" is the property of the same name, "Person.lastName" names it. */
function parseFrom(from: string, name: string): { type: string; property: string } {
  const dot = from.indexOf('.');
  return dot < 0 ? { type: from, property: name } : { type: from.slice(0, dot), property: from.slice(dot + 1) };
}

/**
 * A property's `displayName` as the library resolves it: its own, else its parent model's (`extends`), else that of the
 * property it takes its rules `from`, and so on along the chain. A circular chain (the checks report it) has none.
 */
function resolveDisplayName(metadata: JsonObject, modelType: string, property: string): string | undefined {
  const seen = new Set<string>();
  for (let type = modelType, name = property; !seen.has(`${type}.${name}`); ) {
    seen.add(`${type}.${name}`);
    let from: string | undefined;
    const models = new Set<string>();
    for (let model: string | undefined = type; model && !models.has(model); ) {
      models.add(model);
      const entry: unknown = metadata[model];
      if (!isPlainObject(entry)) break;
      const p = isPlainObject(entry['properties']) ? entry['properties'][name] : undefined;
      if (isPlainObject(p)) {
        if (typeof p['displayName'] === 'string' && p['displayName']) return p['displayName'];
        if (!from && typeof p['from'] === 'string' && p['from']) from = p['from'];
      }
      model = typeof entry['extends'] === 'string' ? entry['extends'] : undefined;
    }
    if (!from) return undefined;
    ({ type, property: name } = parseFrom(from, name));
  }
  return undefined;
}

function describeProperty(name: string, entry: JsonObject, modelType: string, metadata: JsonObject, displayOf: (p: string) => string, options: ReportOptions): PropertyReport {
  const subject: Subject = { text: displayOf(name), modelType, property: name, displayOf, kind: options.kindOf?.(modelType, name) };
  const shorthand: RuleStatement[] = [];
  const hasRequiredRule = Array.isArray(entry['rules']) && entry['rules'].some((v) => v === 'required' || (isPlainObject(v) && v['validator'] === 'required' && !('group' in v)));
  if (entry['required'] === true && !hasRequiredRule) shorthand.push(describeRule({ validator: 'required', id: 'REQUIRED' }, subject));
  if (typeof entry['minLength'] === 'number') shorthand.push(describeRule({ validator: 'minLength', id: 'MIN_LENGTH', context: { minLength: entry['minLength'] } }, subject));
  if (typeof entry['maxLength'] === 'number') shorthand.push(describeRule({ validator: 'maxLength', id: 'MAX_LENGTH', context: { maxLength: entry['maxLength'] } }, subject));
  for (const s of shorthand) s.id = undefined; // the shorthands' ids aren't the user's

  const from = typeof entry['from'] === 'string' && entry['from'] ? entry['from'] : undefined;
  let fromText: string | undefined;
  if (from) {
    const { type, property } = parseFrom(from, name);
    fromText = `Also has the rules of ${resolveDisplayName(metadata, type, property) ?? humanize(property)} on ${withArticle(modelNoun(type))} (${type}.${property}), from this metadata and from the data model.`;
  }
  return {
    name,
    displayName: resolveDisplayName(metadata, modelType, name),
    subject: subject.text,
    required: typeof entry['required'] === 'boolean' ? entry['required'] : undefined,
    minLength: typeof entry['minLength'] === 'number' ? entry['minLength'] : undefined,
    maxLength: typeof entry['maxLength'] === 'number' ? entry['maxLength'] : undefined,
    from,
    fromText,
    comment: comment(entry['$comment']),
    rules: [...shorthand, ...describeRules(entry['rules'], subject, options.validators)],
  };
}

/**
 * A model type's rules, as merged from every map. `metadata` is all the merged metadata, where the display names its
 * properties inherit from other model types (`from`, `extends`) are found.
 */
export function describeModel(name: string, entry: JsonObject, options: ReportOptions = {}, alsoIn: string[] = [], metadata: JsonObject = { [name]: entry }): ModelReport {
  const properties = isPlainObject(entry['properties']) ? entry['properties'] : {};
  const displayOf = (property: string) => resolveDisplayName(metadata, name, property) ?? humanize(property);
  const noun = modelNoun(name);
  const subject: Subject = { text: withArticle(noun).replace(/^a/, 'A'), modelType: name, displayOf };
  const parent = typeof entry['extends'] === 'string' && entry['extends'] ? entry['extends'] : undefined;
  const condition = typeof entry['condition'] === 'string' && entry['condition'].trim() ? entry['condition'] : undefined;
  return {
    name,
    comment: comment(entry['$comment']),
    extends: parent,
    extendsText: parent ? `Everything that applies to ${withArticle(modelNoun(parent))} (${parent}) also applies to ${withArticle(noun)}.` : undefined,
    condition: condition ? { code: condition, text: conditionText(condition, displayOf) } : undefined,
    alsoIn,
    rules: describeRules(entry['rules'], subject, options.validators),
    properties: Object.entries(properties)
      .filter((e): e is [string, JsonObject] => isPlainObject(e[1]))
      .map(([p, e]) => describeProperty(p, e, name, metadata, displayOf, options)),
  };
}

/**
 * Every open map's rules, merged the way the library and the checks see them: one section per model type, under the
 * first map that has it (the others are named), and the global rules from every map in a section of their own.
 */
export function buildRulesReport(maps: readonly { label: string; doc: MetadataDoc }[], options: ReportOptions = {}): RulesReport {
  const merged = mergeDocs(maps.map((m) => m.doc));
  const printed = new Set<string>();
  const globalSources = maps.filter((m) => isPlainObject(m.doc['global']) && Array.isArray(m.doc['global']['rules']) && m.doc['global']['rules'].length).map((m) => m.label);
  const globalEntry = isPlainObject(merged['global']) ? merged['global'] : {};
  const globalComments = maps.flatMap((m) => (isPlainObject(m.doc['global']) ? comment(m.doc['global']['$comment']) ?? [] : []));
  const global = {
    rules: describeRules(globalEntry['rules'], { text: 'Every record', modelType: 'record', displayOf: humanize }, options.validators),
    comment: globalComments.length ? globalComments : undefined,
    sources: globalSources,
  };
  const reports: MapReport[] = maps.map((m) => {
    const models: ModelReport[] = [];
    for (const type of modelKeys(m.doc)) {
      const entry = merged[type];
      if (printed.has(type) || !isPlainObject(entry)) continue;
      printed.add(type);
      const alsoIn = maps.filter((o) => o !== m && isPlainObject(o.doc[type])).map((o) => o.label);
      models.push(describeModel(type, entry, options, alsoIn, merged));
    }
    return { label: m.label, comment: comment(m.doc['$comment']), models };
  });
  const all = reports.flatMap((r) => r.models);
  return {
    global,
    maps: reports,
    modelCount: all.length,
    ruleCount: global.rules.length + all.reduce((n, m) => n + m.rules.length + m.properties.reduce((k, p) => k + p.rules.length, 0), 0),
  };
}

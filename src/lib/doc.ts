// The metadata document as the editor holds it: the parsed JSON itself, so that `$schema`, `$comment`, key order and
// anything the forms don't know about survive a round trip. All updates are immutable (structural sharing), so React
// can compare by reference.

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };

export type Comment = string | string[];

/** A rule as an object: the validator that enforces it (`validator`), and its settings. */
export interface RuleObject {
  validator: string;
  id?: string;
  async?: boolean;
  condition?: string;
  propertyNames?: string[];
  context?: JsonObject;
  $comment?: Comment;
  [key: string]: unknown;
}

/** A rule in a rule list: a validator's name (a rule with its defaults), or a rule object. */
export type RuleItem = string | RuleObject;

export interface GroupEntry {
  group: string;
  rules: RuleItem[];
  $comment?: Comment;
  [key: string]: unknown;
}

/** An entry of a rule list: a rule, or a group of rules. */
export type RuleEntry = RuleItem | GroupEntry;

export interface PropertyEntry {
  from?: string;
  displayName?: string;
  required?: boolean;
  minLength?: number;
  maxLength?: number;
  rules?: RuleEntry[];
  $comment?: Comment;
  [key: string]: unknown;
}

export interface ModelEntry {
  extends?: string;
  condition?: string;
  rules?: RuleEntry[];
  properties?: { [name: string]: PropertyEntry };
  $comment?: Comment;
  [key: string]: unknown;
}

export type MetadataDoc = JsonObject;

/** A path into the document, as keys and array indexes. */
export type Path = (string | number)[];

export const SPECIAL_KEYS = ['$schema', '$comment', 'global'];

export const DEFAULT_SCHEMA_URL =
  'https://raw.githubusercontent.com/Breeze/ideablade-validation/main/spec/validation-metadata.schema.json';

export function newDocument(): MetadataDoc {
  return { $schema: DEFAULT_SCHEMA_URL, global: { rules: [] } };
}

export function isModelKey(key: string): boolean {
  return !SPECIAL_KEYS.includes(key);
}

export function modelKeys(doc: MetadataDoc): string[] {
  return Object.keys(doc).filter(isModelKey);
}

/** A group name used in the metadata, with where: the model types whose rules have it, and "global" for the global rules. */
export interface GroupName {
  name: string;
  usedIn: string[];
  /** How many groups have the name. */
  count: number;
}

/**
 * Every group name in the maps, sorted, with where each is used: in the global rules, a model's model-level rules or
 * a property's rules. A group name isn't unique: the same group in several model types is how an application runs (or
 * shows) one group's rules across them, so the group name field suggests these to keep the names consistent.
 */
export function groupNames(docs: readonly MetadataDoc[]): GroupName[] {
  const found = new Map<string, Set<string>>();
  const counts = new Map<string, number>();
  const collect = (rules: unknown, where: string) => {
    if (!Array.isArray(rules)) return;
    for (const rule of rules) {
      if (!isGroup(rule as Json) || typeof (rule as GroupEntry).group !== 'string' || !(rule as GroupEntry).group) continue;
      const name = (rule as GroupEntry).group;
      if (!found.has(name)) found.set(name, new Set());
      found.get(name)!.add(where);
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  };
  for (const doc of docs) {
    if (isPlainObject(doc['global'])) collect(doc['global']['rules'], 'global');
    for (const modelType of modelKeys(doc)) {
      const entry = doc[modelType];
      if (!isPlainObject(entry)) continue;
      collect(entry['rules'], modelType);
      if (isPlainObject(entry['properties'])) {
        for (const property of Object.values(entry['properties'])) {
          if (isPlainObject(property)) collect(property['rules'], modelType);
        }
      }
    }
  }
  return [...found]
    .map(([name, where]) => ({
      name,
      usedIn: [...where].sort((a, b) => (a === 'global' ? -1 : b === 'global' ? 1 : a.localeCompare(b))),
      count: counts.get(name)!,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function isGroup(rule: RuleEntry | Json): rule is GroupEntry {
  return typeof rule === 'object' && rule !== null && !Array.isArray(rule) && 'group' in rule;
}

export function isPlainObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The name of the validator a rule uses. */
export function validatorName(rule: RuleItem): string {
  return typeof rule === 'string' ? rule : rule.validator;
}

export function getIn(doc: Json | undefined, path: Path): Json | undefined {
  let current: Json | undefined = doc;
  for (const key of path) {
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Record<string | number, Json>)[key as never];
  }
  return current;
}

/**
 * Sets a value at a path, creating objects on the way. `undefined` removes the key (or array item). Objects that end
 * up empty are kept: an empty `properties` or `context` is harmless and is what the user just made.
 */
export function setIn(doc: Json | undefined, path: Path, value: Json | undefined): Json {
  if (path.length === 0) return value ?? null;
  const [key, ...rest] = path;
  if (typeof key === 'number') {
    const array = Array.isArray(doc) ? [...doc] : [];
    if (rest.length === 0 && value === undefined) {
      array.splice(key, 1);
    } else {
      array[key] = setIn(array[key], rest, value);
    }
    return array;
  }
  const object: JsonObject = isPlainObject(doc) ? { ...doc } : {};
  if (rest.length === 0 && value === undefined) {
    delete object[key];
  } else {
    object[key] = setIn(object[key], rest, value);
  }
  return object;
}

/** Renames a key in an object, keeping its position. */
export function renameKey(object: JsonObject, from: string, to: string): JsonObject {
  const result: JsonObject = {};
  for (const [key, value] of Object.entries(object)) {
    result[key === from ? to : key] = value;
  }
  return result;
}

/** Where a rule is in a rule list: at `index` in the group at `group` (an index in the list), or in the list itself. */
export interface RuleLocation {
  group?: number;
  index: number;
}

/**
 * Moves the rule at `from` to `to`, within one rule list and its groups: into a group, out of one, from one group to
 * another, or within a list. `to.index` is a position in the target list as it is before the move: the rule goes
 * before the entry there, or at the end for the list's length. Only rules move, not groups (groups can't nest).
 * Returns the rules unchanged when `from` is no rule or `to` no group.
 */
export function moveRuleTo(rules: readonly RuleEntry[], from: RuleLocation, to: RuleLocation): RuleEntry[] {
  const list = [...rules];
  const groupAt = (i: number | undefined) => (i === undefined ? undefined : isGroup(list[i]) ? (list[i] as GroupEntry) : null);
  const fromGroup = groupAt(from.group);
  const toGroup = groupAt(to.group);
  if (fromGroup === null || toGroup === null) return [...rules];
  const source = fromGroup ? [...(Array.isArray(fromGroup.rules) ? fromGroup.rules : [])] : list;
  const rule = source[from.index];
  if (rule === undefined || isGroup(rule)) return [...rules];

  source.splice(from.index, 1);
  if (fromGroup) list[from.group!] = { ...fromGroup, rules: source as RuleItem[] };
  const sameList = from.group === to.group;
  const target = sameList ? source : toGroup ? [...(Array.isArray(toGroup.rules) ? toGroup.rules : [])] : list;
  let index = to.index;
  if (sameList && from.index < index) index--;
  target.splice(Math.max(0, Math.min(index, target.length)), 0, rule);
  if (toGroup && !sameList) {
    // A rule taken out of the list before the group moved the group up by one.
    const at = from.group === undefined && from.index < to.group! ? to.group! - 1 : to.group!;
    list[at] = { ...toGroup, rules: target as RuleItem[] };
  }
  return list;
}

export function moveItem<T>(array: readonly T[], from: number, to: number): T[] {
  const copy = [...array];
  if (to < 0 || to >= copy.length) return copy;
  const [item] = copy.splice(from, 1);
  copy.splice(to, 0, item);
  return copy;
}

/** Formats the document the way the TempHire file is formatted: two-space JSON with a trailing newline. */
export function stringify(doc: Json): string {
  return JSON.stringify(doc, null, 2) + '\n';
}

/** Finds the line of a path in the formatted JSON, for jumping from an issue to the raw view. Best effort. */
export function lineOfPath(text: string, path: Path): number | undefined {
  const lines = text.split('\n');
  let line = 0;
  let depthIndent = 0;
  for (const key of path) {
    depthIndent += 2;
    if (typeof key === 'number') {
      // Count the items at this indentation.
      let count = -1;
      for (let i = line + 1; i < lines.length; i++) {
        const indent = lines[i].length - lines[i].trimStart().length;
        if (indent < depthIndent) return line + 1;
        if (indent === depthIndent && !/^[\]}]/.test(lines[i].trimStart())) {
          count++;
          if (count === key) {
            line = i;
            break;
          }
        }
      }
      continue;
    }
    const needle = ' '.repeat(depthIndent) + JSON.stringify(key) + ':';
    const found = lines.findIndex((l, i) => i > line && l.startsWith(needle));
    if (found < 0) return line + 1;
    line = found;
  }
  return line + 1;
}

/**
 * Several metadata documents as one, merged the way the library merges several metadata maps: rule lists are
 * concatenated, properties with the same name are merged, and scalar settings take the last value. For looking up
 * models and properties across the open documents (checks, completion, the tester's sample).
 */
export function mergeDocs(docs: readonly MetadataDoc[]): MetadataDoc {
  if (docs.length === 1) return docs[0];
  const list = (value: unknown): Json[] => (Array.isArray(value) ? value : []);
  const result: JsonObject = {};
  for (const doc of docs) {
    for (const [key, value] of Object.entries(doc)) {
      if (!isPlainObject(value)) continue;
      if (key === 'global') {
        const previous = isPlainObject(result['global']) ? result['global'] : {};
        result['global'] = { ...previous, rules: [...list(previous['rules']), ...list(value['rules'])] };
        continue;
      }
      if (!isModelKey(key)) continue;
      const previous = isPlainObject(result[key]) ? result[key] : {};
      const properties: JsonObject = { ...(isPlainObject(previous['properties']) ? previous['properties'] : {}) };
      for (const [name, property] of Object.entries(isPlainObject(value['properties']) ? value['properties'] : {})) {
        if (!isPlainObject(property)) continue;
        const before = isPlainObject(properties[name]) ? properties[name] : {};
        properties[name] = { ...before, ...property, rules: [...list(before['rules']), ...list(property['rules'])] };
      }
      result[key] = { ...previous, ...value, rules: [...list(previous['rules']), ...list(value['rules'])], properties };
    }
  }
  return result;
}

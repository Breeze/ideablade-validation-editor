// Metadata in the format before IdeaBlade Validation 0.4.0, converted to the current one. Up to 0.3 the rule lists
// were called `validators` (global, model, property and group), and a rule object named its validator with `name`;
// since 0.4.0 they're `rules` and `validator`, and nothing else changed. The library no longer reads the old format
// (it throws ValidationConfigurationError), so the editor converts files in it when it opens them (EditorStore):
// they open with unsaved changes, and the user saves them.
//
// Only those keys change, where the format has them: `validators` of `global`, of a model type, of a property and of
// a group; `name` of a rule object in a rule list. Model types, properties, `context` and everything else are left
// alone, so is key order (a renamed key stays where it was), `$comment` and any key the editor doesn't know.

import { type Json, type JsonObject, type Path, isModelKey, isPlainObject } from './doc';

/** One key renamed: where it was, and the old and new name. */
export interface MigrationChange {
  /** The path of the object the key is in, e.g. `['Customer', 'properties', 'email']` or `['Customer', 'rules', 0]`. */
  path: Path;
  from: 'validators' | 'name';
  to: 'rules' | 'validator';
}

export interface MigrationResult {
  /** The metadata in the current format: the object given, unchanged (the same object), when it was in it already. */
  doc: JsonObject;
  /** Whether anything was converted: the metadata was in the old format. */
  migrated: boolean;
  /** What was renamed, in document order. */
  changes: MigrationChange[];
}

/**
 * The metadata in the current format (0.4.0): every `validators` key where a rule list belongs renamed to `rules`,
 * and `name` to `validator` in every rule object (one with `name` and no `validator`). Pure: the object given is not
 * changed; parts that need no change are shared. Running it on its own result changes nothing.
 */
export function migrateMetadata(doc: JsonObject): MigrationResult {
  const changes: MigrationChange[] = [];
  let changed = false;
  const result: JsonObject = {};
  for (const [key, value] of Object.entries(doc)) {
    let next = value;
    if (key === 'global' && isPlainObject(value)) {
      next = migrateContainer(value, ['global'], changes);
    } else if (isModelKey(key) && isPlainObject(value)) {
      next = migrateModel(value, [key], changes);
    }
    if (next !== value) changed = true;
    result[key] = next;
  }
  return changed ? { doc: result, migrated: true, changes } : { doc, migrated: false, changes: [] };
}

/** Whether metadata is in the format before 0.4.0, anywhere in it: a `validators` list, or a rule object with `name`. */
export function isOldFormat(doc: JsonObject): boolean {
  return migrateMetadata(doc).migrated;
}

/** A model type: its own rule list, and each property's. */
function migrateModel(model: JsonObject, path: Path, changes: MigrationChange[]): JsonObject {
  let result = migrateContainer(model, path, changes);
  const properties = result['properties'];
  if (isPlainObject(properties)) {
    let propertiesChanged = false;
    const next: JsonObject = {};
    for (const [name, property] of Object.entries(properties)) {
      const migrated = isPlainObject(property) ? migrateContainer(property, [...path, 'properties', name], changes) : property;
      if (migrated !== property) propertiesChanged = true;
      next[name] = migrated;
    }
    if (propertiesChanged) result = { ...result, properties: next };
  }
  return result;
}

/**
 * Something that has a rule list (`global`, a model type, a property, a group): `validators` renamed to `rules` where
 * it is, and the list's rules converted. With both keys (half converted by hand), the lists are joined in the order
 * the keys come, under `rules` where the first of them is.
 */
function migrateContainer(container: JsonObject, path: Path, changes: MigrationChange[]): JsonObject {
  const hasOld = 'validators' in container;
  if (hasOld) changes.push({ path, from: 'validators', to: 'rules' });
  const result: JsonObject = {};
  let changed = hasOld;
  for (const [key, value] of Object.entries(container)) {
    if (key !== 'validators' && key !== 'rules') {
      result[key] = value;
      continue;
    }
    const list = Array.isArray(value) ? migrateList(value, [...path, 'rules'], changes) : value;
    if (list !== value) changed = true;
    if (!hasOld) {
      result['rules'] = list;
    } else if (!('rules' in result)) {
      result['rules'] = list;
    } else {
      // Both keys: join the lists (a key that isn't a list is kept as the schema check will report it).
      const before = result['rules'];
      result['rules'] = Array.isArray(before) && Array.isArray(list) ? [...before, ...list] : before;
    }
  }
  // (After joining, a change in the second list is reported at its index in that list, not in the joined one.)
  return changed ? result : container;
}

/** A rule list: groups converted as containers, rule objects with `name` (and no `validator`) renamed. */
function migrateList(list: Json[], path: Path, changes: MigrationChange[]): Json[] {
  let changed = false;
  const result = list.map((item, i) => {
    if (!isPlainObject(item)) return item;
    const next = 'group' in item ? migrateContainer(item, [...path, i], changes) : migrateRule(item, [...path, i], changes);
    if (next !== item) changed = true;
    return next;
  });
  return changed ? result : list;
}

/** A rule object: `name` renamed to `validator` in its place, unless it has a `validator` already. */
function migrateRule(rule: JsonObject, path: Path, changes: MigrationChange[]): JsonObject {
  if (!('name' in rule) || 'validator' in rule) return rule;
  changes.push({ path, from: 'name', to: 'validator' });
  const result: JsonObject = {};
  for (const [key, value] of Object.entries(rule)) result[key === 'name' ? 'validator' : key] = value;
  return result;
}

/** "a.json", "a.json and b.ts", "a.json, b.ts and c.cs". */
export function listNames(names: readonly string[]): string {
  return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** What the editor tells the user about the files it converted when it opened them (the notice above the forms). */
export function migrationMessage(fileNames: readonly string[]): string {
  const one = fileNames.length === 1;
  return (
    `${one ? fileNames[0] : `${fileNames.length} files`} ${one ? 'was' : 'were'} in the metadata format before IdeaBlade Validation 0.4.0 ` +
    `and ${one ? 'has' : 'have'} been converted${one ? '' : `: ${listNames(fileNames)}`}. ` +
    "'validators' is now 'rules', and in each rule 'name' is now 'validator'. " +
    `${one ? "It's" : "They're"} not saved yet: save ${one ? 'it' : 'them'} to keep the new format, which the library needs from 0.4.0 on.`
  );
}

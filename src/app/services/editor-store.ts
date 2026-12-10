import { Injectable, computed, effect, signal } from '@angular/core';

import { type ValidatorInfo, validatorCatalog } from '../../lib/catalog';
import { type Issue, checkDocument } from '../../lib/check';
import type { CompletionEnv } from '../../lib/completion';
import { insertCsMetadata, newCsMetadataFile, pascalCaseFromFile, readCsMetadata, removeCsMetadata, writeCsMetadata } from '../../lib/cs-metadata';
import {
  type Json,
  type JsonObject,
  type MetadataDoc,
  type Path,
  type RuleEntry,
  type RuleObject,
  getIn,
  groupNames,
  isPlainObject,
  mergeDocs,
  modelKeys,
  newDocument,
  renameKey,
  setIn,
  stringify,
} from '../../lib/doc';
import { mergeMaps, mergeModel } from '../../lib/merge';
import { migrationMessage } from '../../lib/migrate';
import { buildRulesReport } from '../../lib/rule-statements';
import { renderRulesHtml } from '../../lib/rules-html';
import { type ModelSource, type ValueKind, appFunctions, appValidators, buildCatalog, fileName, parseSource, valueKind } from '../../lib/sources';
import { type PatternMatch, type PrintMode, type Project, type ProjectState, type RegexTestSet, host } from './host';
import type { ThemeSetting } from './theme';
import { type DocFormat, FORMAT_LABELS, MetadataDocument, NEW_FILE_NAMES, NEW_TS_NAME, formatOf } from './metadata-document';

export { type DocFormat, FORMAT_LABELS, MetadataDocument, formatOf } from './metadata-document';

/** What the main area shows: a document's own settings (global rules, `$comment`) or one of its model types. */
export type Selection = { docId: string; kind: 'document' } | { docId: string; kind: 'model'; name: string };

/** An issue with the document it's in. */
export interface DocIssue extends Issue {
  docId: string;
}

const SETTINGS_KEY = 'editor.settings';
const SOURCES_KEY = (file: string) => `editor.sources:${file.toLowerCase()}`;
/** The project file's extension (IdeaBlade Validation Project): the editor finds one next to a metadata file or in a folder above it. */
export const PROJECT_EXTENSION = '.ivproj';

/** "1 file", "12 files". */
function filesCount(n: number): string {
  return `${n} ${n === 1 ? 'file' : 'files'}`;
}

function projectLabel(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts.length > 1 ? `${parts[parts.length - 2]}/${parts[parts.length - 1]}` : path;
}

function unique(paths: string[]): string[] {
  const seen = new Set<string>();
  return paths.filter((p) => !seen.has(p.toLowerCase()) && seen.add(p.toLowerCase()));
}

/** A source entry with wildcards (`*`, `?`, `[`): a pattern for a folder of sources, not a file. */
export const isPattern = (entry: string): boolean => /[*?[]/.test(entry);

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  const lower = (list: readonly string[]) => new Set(list.map((p) => p.toLowerCase()));
  const x = lower(a);
  const y = lower(b);
  return x.size === y.size && [...x].every((p) => y.has(p));
}

/** JSON with sorted keys, to compare objects whatever order their keys were added in. */
function stableJson(value: unknown): string {
  return JSON.stringify(value, (_k, v) =>
    v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v,
  );
}

const REGEX_TESTS_KEY = 'editor.regexTests';

function loadRegexTests(): Record<string, RegexTestSet> {
  try {
    return JSON.parse(localStorage.getItem(REGEX_TESTS_KEY) ?? '{}');
  } catch {
    return {};
  }
}
const EMPTY: MetadataDoc = {};

interface Settings {
  customValidators: string[];
  camelCase: boolean;
  theme: ThemeSetting;
}

/**
 * The editor's state, as signals: the open metadata documents, the sources, and the checks. Editing works on the
 * selected document; the checks, completion and the tester see all of them, merged as the library merges several
 * metadata maps.
 */
@Injectable({ providedIn: 'root' })
export class EditorStore {
  readonly documents = signal<MetadataDocument[]>([]);
  readonly selection = signal<Selection | undefined>(undefined);
  readonly sources = signal<ModelSource[]>([]);
  readonly settings = signal<Settings>(loadSettings());
  /**
   * Values to try against each `pattern` rule, that should pass and should fail, by rule (`Model.property`, with the
   * group and id where there are). Kept in the project file, so the team shares them; without one, for this user.
   */
  readonly regexTests = signal<Record<string, RegexTestSet>>(loadRegexTests());
  /** The path of the issue last clicked, so the JSON view can scroll to it. */
  readonly focusPath = signal<Path | undefined>(undefined);
  readonly status = signal<string>('');

  /** The selected document, which the forms and the JSON view edit. */
  readonly active = computed(() => {
    const docs = this.documents();
    return docs.find((d) => d.id === this.selection()?.docId) ?? docs[0];
  });
  readonly doc = computed(() => this.active()?.doc() ?? EMPTY);
  readonly filePath = computed(() => this.active()?.path());
  readonly jsonText = computed(() => this.active()?.jsonText() ?? '');
  readonly invalidText = computed(() => this.active()?.invalidText());
  readonly readOnly = computed(() => this.active()?.readOnly());
  /** The project (*.ivproj) in use, as last read or saved: the files and settings a team shares. */
  readonly project = signal<Project | undefined>(undefined);
  /**
   * Metadata files closed with their ✕: they leave the project when it's saved. Kept as a list rather than taking the
   * open files as the project's, so a listed file that didn't open (moved, broken) isn't dropped without a word.
   */
  private readonly closedMetadata = signal<string[]>([]);
  /**
   * What the project file would say now: its metadata files and the newly opened ones, less the ones closed, the
   * loaded sources, and the shared settings.
   */
  readonly projectState = computed<ProjectState>(() => {
    const open = this.documents().map((d) => d.path()).filter((p): p is string => !!p);
    const closed = new Set(this.closedMetadata().map((p) => p.toLowerCase()));
    return {
      metadata: unique([...(this.project()?.metadata ?? []), ...open]).filter((p) => !closed.has(p.toLowerCase())),
      sources: this.sourceEntries(),
      otherValidators: this.settings().customValidators,
      camelCase: this.settings().camelCase,
      regexTests: this.regexTests(),
    };
  });
  readonly projectDirty = computed(() => {
    const p = this.project();
    if (!p) return false;
    const s = this.projectState();
    return (
      !sameSet(s.metadata, p.metadata) ||
      !sameSet(s.sources, p.sources) ||
      !sameSet(s.otherValidators, p.otherValidators) ||
      s.camelCase !== p.camelCase ||
      stableJson(s.regexTests) !== stableJson(p.regexTests ?? {})
    );
  });

  /** Sets the values to try for a pattern rule (an empty set is removed). */
  setRegexTests(key: string, tests: RegexTestSet): void {
    const all = { ...this.regexTests() };
    const clean: RegexTestSet = {
      shouldPass: (tests.shouldPass ?? []).slice(),
      shouldFail: (tests.shouldFail ?? []).slice(),
    };
    if (clean.shouldPass.some((v) => v !== '') || clean.shouldFail.some((v) => v !== '')) all[key] = clean;
    else delete all[key];
    this.regexTests.set(all);
    if (!this.project()) localStorage.setItem(REGEX_TESTS_KEY, JSON.stringify(all));
  }

  /**
   * Moves test values to new keys when what they're keyed by changes (a model, property or group renamed, a
   * model-level rule's id changed), so they stay with their rule. `rename` returns the new key, or undefined to keep it.
   */
  moveRegexTests(rename: (key: string) => string | undefined): void {
    const all: Record<string, RegexTestSet> = {};
    let moved = false;
    for (const [key, tests] of Object.entries(this.regexTests())) {
      const next = rename(key);
      if (next !== undefined && next !== key) moved = true;
      all[next ?? key] = tests;
    }
    if (!moved) return;
    this.regexTests.set(all);
    if (!this.project()) localStorage.setItem(REGEX_TESTS_KEY, JSON.stringify(all));
  }

  /**
   * Saving a metadata file also saves its rules' test values to the project file, so they're there for the next edit.
   * Only the test values: the project's other changes (sources, settings) wait for the project's own Save.
   */
  private async saveRegexTestsToProject(): Promise<void> {
    const project = this.project();
    if (!project || stableJson(this.regexTests()) === stableJson(project.regexTests ?? {})) return;
    if (!(await this.checkBeforeWrite(project.path))) return;
    try {
      const saved = await host.writeProject(project.path, {
        metadata: project.metadata,
        sources: project.sources,
        otherValidators: project.otherValidators,
        camelCase: project.camelCase,
        regexTests: this.regexTests(),
      });
      this.project.set(saved);
      this.rememberDiskText(project.path, (await host.readFile(project.path)).text);
    } catch (e) {
      this.status.set(`Could not save the test values to the project: ${(e as Error).message}`);
    }
  }
  /**
   * Saved maps removed with their ✕, by file: they're deleted from the file when it's saved. Until then the file shows
   * as unsaved, and closing it without saving keeps them.
   */
  readonly removedMaps = signal<{ path: string; format: DocFormat; name: string }[]>([]);
  readonly dirty = computed(() => this.documents().some((d) => d.dirty()) || this.projectDirty() || this.removedMaps().length > 0);

  /** The maps removed from this file and not saved yet. */
  removalsIn(path: string | undefined): { path: string; format: DocFormat; name: string }[] {
    return path ? this.removedMaps().filter((r) => r.path.toLowerCase() === path.toLowerCase()) : [];
  }

  private forgetRemovals(path: string): void {
    this.removedMaps.update((all) => all.filter((r) => r.path.toLowerCase() !== path.toLowerCase()));
  }
  readonly title = computed(() => {
    const active = this.active();
    const others = this.documents().length - 1;
    return `${this.dirty() ? '● ' : ''}${active?.label() ?? 'No document'}${others > 0 ? ` (+${others})` : ''} — IdeaBlade Validation Editor`;
  });

  /** All open documents as one, as the library merges them: for looking up models and properties. */
  readonly allDocs = computed(() => this.documents().map((d) => d.doc()));
  readonly view = computed(() => (this.allDocs().length ? mergeDocs(this.allDocs()) : EMPTY));

  readonly catalog = computed(() => buildCatalog(this.sources()));
  /** The selected document's model types. */
  readonly modelTypes = computed(() => modelKeys(this.doc()));
  /** Model types in any open document. */
  readonly metadataTypes = computed(() => modelKeys(this.view()));
  /** Model types for pickers: the documents' and the sources'. */
  readonly allModelTypes = computed(() => [...new Set([...this.metadataTypes(), ...this.catalog().keys()])].sort());
  /** The application's validators and expression functions, found in the TS / C# sources. */
  readonly appValidators = computed(() => appValidators(this.sources()));
  readonly appFunctions = computed(() => appFunctions(this.sources()));
  /** Every validator the editor offers: built-in, the application's, and those named in the settings. */
  readonly validators = computed(() => validatorCatalog(this.appValidators(), this.settings().customValidators));
  readonly validatorNames = computed(() => this.validators().map((v) => v.name));
  /** Every group name in the open maps, with the model types that use it: what the group name field suggests. */
  readonly groupNames = computed(() => groupNames(this.allDocs()));

  /**
   * The kind of value a property holds (text, number, true/false, date), from its type in the model sources, on the
   * model type or one it extends; undefined when no source declares it, or its type isn't one of those.
   */
  propertyKind(modelType: string | undefined, propertyName: string | undefined): ValueKind | undefined {
    const seen = new Set<string>();
    for (let type = modelType; type && propertyName && !seen.has(type); ) {
      seen.add(type);
      const declared = this.catalog().get(type)?.properties.find((p) => p.name === propertyName)?.type;
      if (declared !== undefined) return valueKind(declared);
      const entry = this.view()[type];
      type = isPlainObject(entry) && typeof entry['extends'] === 'string' ? entry['extends'] : undefined;
    }
    return undefined;
  }
  /** Validator names besides the built-in ones, for the checks and the tester's stand-ins. */
  readonly extraValidatorNames = computed(() => [...new Set([...this.appValidators().map((v) => v.name), ...this.settings().customValidators])]);
  readonly completionEnv = computed<CompletionEnv>(() => ({ doc: this.view(), catalog: this.catalog(), functions: this.appFunctions() }));

  /** The issues of every open document. */
  readonly allIssues = computed<DocIssue[]>(() => {
    const docs = this.documents();
    const workspace = this.allDocs();
    const options = { customValidators: this.extraValidatorNames(), catalog: this.catalog(), appValidators: this.appValidators(), functions: this.appFunctions(), workspace };
    return docs.flatMap((d) => {
      const issues: Issue[] = checkDocument(d.doc(), options);
      // A model type in several documents: the library merges them, which is easy to miss.
      for (const type of modelKeys(d.doc())) {
        const others = docs.filter((o) => o !== d && isPlainObject(o.doc()[type])).map((o) => o.label());
        if (others.length) issues.push({ severity: 'info', path: [type], origin: 'library', message: `'${type}' is also in ${others.join(', ')}. The library merges them: rules are added together, and settings like extends take the last value.` });
      }
      return issues.map((i) => ({ ...i, docId: d.id }));
    });
  });
  /** The selected document's issues. */
  readonly issues = computed<Issue[]>(() => this.allIssues().filter((i) => i.docId === this.active()?.id));
  readonly errorCount = computed(() => this.allIssues().filter((i) => i.severity === 'error').length);
  readonly warningCount = computed(() => this.allIssues().filter((i) => i.severity === 'warning').length);

  constructor() {
    // A file appeared in or disappeared from a source pattern's folder (a new DTO, a deleted entity).
    host.onPatternMatches((matches) => void this.applyPatternMatches(matches));
    // The folders the source patterns point at are watched, saved to a project or not; again when they change.
    const patterns = computed(() => this.sourcePatterns().map((p) => p.pattern).join('\n'));
    effect(() => void host.watchPatterns(patterns() ? patterns().split('\n') : []));
    // File → Close Project only while there's one.
    effect(() => host.setProjectOpen(!!this.project()));
    // File → Discard All Unsaved Changes only while there's something to discard.
    effect(() => host.setUnsaved(this.dirty()));
    // The sidebar selection is remembered for this user (with the window's place, not in the project file), once the
    // files are open and the previous one has been restored.
    effect(() => {
      const key = this.workspaceKey();
      const selection = this.selection();
      if (!this.selectionRestored() || !key || !selection) return;
      const doc = this.document(selection.docId);
      if (!doc?.path()) return;
      host.saveSelection(key, {
        path: doc.path(),
        name: doc.name(),
        kind: selection.kind,
        model: selection.kind === 'model' ? selection.name : undefined,
      });
    });
    // Every file the editor has open is watched: the sources (reloaded as they change), and the metadata files and the
    // project file (which ask first: the user may be in the middle of editing them).
    effect(() => void host.watchSources(this.watchedPaths()));
    host.onSourceChanged((change) => {
      const lower = change.path.toLowerCase();
      if (lower === this.project()?.path.toLowerCase() || this.documents().some((d) => d.path()?.toLowerCase() === lower)) {
        this.noteOutsideChange(change);
      }
      if (!this.sources().some((s) => s.path === change.path)) return;
      if (change.text !== undefined) {
        this.replaceSource(parseSource(change.path, change.text, this.settings(), change));
        this.status.set(`Reloaded ${fileName(change.path)}`);
      } else {
        this.replaceSource({ ...this.sources().find((s) => s.path === change.path)!, error: change.error, loadedAt: Date.now() });
      }
    });
  }

  // ---- Files changed outside the editor

  /** The files to watch: sources, open metadata files, the project file. */
  readonly watchedPaths = computed(() =>
    unique([
      ...this.sources().map((s) => s.path),
      ...this.documents().map((d) => d.path()).filter((p): p is string => !!p),
      ...(this.project() ? [this.project()!.path] : []),
    ]),
  );

  /**
   * Each file's text as the editor last read or wrote it. A change on disk that differs from it was made outside the
   * editor (our own saves match it), and a save checks against it so it doesn't overwrite such a change unasked.
   */
  private readonly diskTexts = new Map<string, string>();
  private rememberDiskText(path: string, text: string): void {
    this.diskTexts.set(path.toLowerCase(), text);
  }
  private diskText(path: string): string | undefined {
    return this.diskTexts.get(path.toLowerCase());
  }

  private readonly outsideChanges = new Map<string, { path: string; text?: string }>();
  private outsideTimer?: ReturnType<typeof setTimeout>;
  private askingAboutChanges = false;

  /** A metadata or project file changed on disk. Collected for a moment (a git pull changes several), then asked about. */
  private noteOutsideChange(change: { path: string; text?: string }): void {
    if (change.text !== undefined && change.text === this.diskText(change.path)) return; // our own save, or no real change
    this.outsideChanges.set(change.path.toLowerCase(), { path: change.path, text: change.text });
    clearTimeout(this.outsideTimer);
    this.outsideTimer = setTimeout(() => void this.askAboutOutsideChanges(), 600);
  }

  /** Tells the user which files changed outside the editor, and reloads them if they want. Never on its own. */
  private async askAboutOutsideChanges(): Promise<void> {
    if (this.askingAboutChanges) {
      this.outsideTimer = setTimeout(() => void this.askAboutOutsideChanges(), 600);
      return;
    }
    // Leave out what's been dealt with meanwhile (reloaded, or saved over after the save warning).
    const changes = [...this.outsideChanges.values()].filter((c) => c.text === undefined || c.text !== this.diskText(c.path));
    this.outsideChanges.clear();
    if (!changes.length) return;
    const gone = changes.filter((c) => c.text === undefined);
    const changed = changes.filter((c) => c.text !== undefined);
    if (gone.length) {
      this.status.set(`${gone.map((c) => fileName(c.path)).join(', ')} ${gone.length === 1 ? 'was' : 'were'} deleted or moved outside the editor. Saving writes ${gone.length === 1 ? 'it' : 'them'} again.`);
    }
    if (!changed.length) return;
    this.askingAboutChanges = true;
    try {
      const lines = changed.map((c) => {
        const unsaved = this.isProjectPath(c.path)
          ? this.projectDirty()
          : this.documents().some((d) => d.path()?.toLowerCase() === c.path.toLowerCase() && d.dirty()) || this.removalsIn(c.path).length > 0;
        return `• ${fileName(c.path)}${unsaved ? ': you have unsaved changes here, which reloading discards' : ''}`;
      });
      const title = changed.length === 1 ? `${fileName(changed[0].path)} changed outside the editor` : `${changed.length} files changed outside the editor`;
      const choice = await host.confirm(
        title,
        `${lines.join('\n')}\n\nReload to see the changes. If you keep the editor's version, saving warns you before it overwrites the changes on disk.`,
        ['Reload', "Keep the editor's version"],
      );
      if (choice === 0) {
        for (const c of changed) await this.reloadFromDisk(c.path, c.text!);
        this.status.set(`Reloaded ${changed.map((c) => fileName(c.path)).join(', ')}`);
      } else {
        this.status.set(`Kept the editor's version of ${changed.map((c) => fileName(c.path)).join(', ')}`);
      }
    } finally {
      this.askingAboutChanges = false;
    }
  }

  private isProjectPath(path: string): boolean {
    return path.toLowerCase() === this.project()?.path.toLowerCase();
  }

  /** Replaces what the editor has of a file with its text on disk: a metadata file's maps, or the project. */
  async reloadFromDisk(path: string, text: string): Promise<void> {
    if (this.isProjectPath(path)) {
      let project: Project;
      try {
        project = await host.readProject(path);
      } catch (e) {
        this.status.set(`${fileName(path)} doesn't read: ${(e as Error).message}`);
        return;
      }
      this.rememberDiskText(path, text);
      this.project.set(project);
      this.closedMetadata.set([]); // reloaded: the file on disk says which metadata files are in it
      this.applyProjectSettings(project);
      this.sourcePatterns.set(project.patterns ?? []);
      this.sources.set(this.sources().filter((s) => project.sourceFiles.includes(s.path)));
      await this.loadSourcePaths(project.sourceFiles.filter((p) => !this.sources().some((s) => s.path === p)), false);
      // Metadata files the project now lists open too, as when opening it.
      for (const file of project.metadata) {
        if (!this.documents().some((d) => d.path()?.toLowerCase() === file.toLowerCase())) await this.openPath(file);
      }
      return;
    }
    const docs = this.documents();
    const old = docs.filter((d) => d.path()?.toLowerCase() === path.toLowerCase());
    if (!old.length) return;
    const fresh = await this.parseDocuments(path, text);
    this.rememberDiskText(path, text);
    this.forgetRemovals(path);
    const index = docs.indexOf(old[0]);
    this.documents.set([...docs.slice(0, index).filter((d) => !old.includes(d)), ...fresh, ...docs.slice(index).filter((d) => !old.includes(d))]);
    // Stay on what was selected: the same map, and the same model if it's still there.
    const selection = this.selection();
    const selectedOld = old.find((d) => d.id === selection?.docId);
    if (selection && selectedOld) {
      const match = fresh.find((d) => (d.name() ?? '') === (selectedOld.name() ?? '')) ?? fresh[0];
      if (!match) this.selection.set(this.documents()[0] ? { docId: this.documents()[0].id, kind: 'document' } : undefined);
      else if (selection.kind === 'model' && isPlainObject(match.doc()[selection.name])) this.selection.set({ docId: match.id, kind: 'model', name: selection.name });
      else this.selection.set({ docId: match.id, kind: 'document' });
    }
  }

  /**
   * Before writing a file: has it changed on disk since the editor read or wrote it? Then warn, and let the user
   * overwrite, reload instead, or cancel. True when the write may go ahead.
   */
  private async checkBeforeWrite(path: string): Promise<boolean> {
    const known = this.diskText(path);
    if (known === undefined) return true;
    let current: string;
    try {
      current = (await host.readFile(path)).text;
    } catch {
      return true; // deleted: writing creates it again
    }
    if (current === known) return true;
    const choice = await host.confirm(
      `${fileName(path)} changed outside the editor`,
      `${path}\n\nIt changed on disk after the editor read it (in another editor, another session, a git pull). Saving now overwrites those changes with the editor's version, and they're lost.`,
      ['Overwrite', 'Reload from disk', 'Cancel'],
    );
    if (choice === 0) return true;
    if (choice === 1) {
      await this.reloadFromDisk(path, current);
      this.status.set(`Reloaded ${fileName(path)}; nothing saved`);
    } else {
      this.status.set(`Didn't save ${fileName(path)}`);
    }
    return false;
  }

  validatorInfo(name: string): ValidatorInfo | undefined {
    return this.validators().find((v) => v.name === name);
  }

  document(id: string): MetadataDocument | undefined {
    return this.documents().find((d) => d.id === id);
  }

  // ---- Editing (the selected document)

  update(path: Path, value: Json | undefined): void {
    const active = this.active();
    if (!active) return;
    if (active.readOnly()) {
      this.status.set(`${active.label()} can't be edited here: ${active.readOnly()}`);
      return;
    }
    active.setDoc(setIn(active.doc(), path, value) as MetadataDoc);
  }

  get(path: Path): Json | undefined {
    return getIn(this.doc(), path);
  }

  setJsonText(text: string): void {
    const active = this.active();
    if (active && !active.readOnly()) active.setJsonText(text);
  }

  /**
   * Edits a rule, turning a bare validator name into a rule object when needed and back when only the validator is
   * left.
   */
  updateRule(path: Path, change: (v: RuleObject) => RuleObject): void {
    const current = this.get(path) as RuleEntry | undefined;
    const object: RuleObject = typeof current === 'string' ? { validator: current } : { ...(current as RuleObject) };
    const changed = change(object);
    if (isPlainObject(changed.context) && Object.keys(changed.context).length === 0) delete changed.context;
    const keys = Object.keys(changed).filter((k) => changed[k] !== undefined);
    this.update(path, keys.length === 1 && keys[0] === 'validator' ? changed.validator : (changed as Json));
  }

  /** Adds a model type to a metadata file (each file has its own Add in the sidebar), and selects it. */
  addModel(name: string, docId = this.active()?.id): void {
    const doc = docId ? this.document(docId) : undefined;
    name = name.trim();
    if (!name || !doc || doc.readOnly()) return;
    this.selection.set({ docId: doc.id, kind: 'document' }); // edits go to the selected file: this one
    if (!doc.doc()[name]) this.update([name], { properties: {} });
    if (doc.doc()[name]) this.selection.set({ docId: doc.id, kind: 'model', name });
  }

  renameModel(from: string, to: string): void {
    const active = this.active();
    to = to.trim();
    if (!active || active.readOnly() || !to || to === from || active.doc()[to] !== undefined) return;
    active.setDoc(renameKey(active.doc(), from, to));
    this.selection.set({ docId: active.id, kind: 'model', name: to });
    // Test values are keyed 'Model.property', 'Model@group#id' and so on.
    this.moveRegexTests((key) => (/^[.@#]/.test(key.slice(from.length)) && key.startsWith(from) ? to + key.slice(from.length) : undefined));
  }

  removeModel(name: string): void {
    const active = this.active();
    if (!active) return;
    this.update([name], undefined);
    this.selection.set({ docId: active.id, kind: 'document' });
  }

  select(selection: Selection): void {
    this.selection.set(selection);
  }

  /** Selects what an issue is about and asks the JSON view to scroll to it. */
  /**
   * An issue clicked in the Issues tab: selects what it's about (its model type, or the map's own settings), and asks
   * for it to be shown where it is in the forms: the property and rule cards on its path open themselves
   * (revealsInside), and the shell scrolls to its message and highlights it (App). One that has no place in the forms
   * is shown in the JSON view instead (showInJson).
   */
  focusIssue(issue: DocIssue): void {
    const first = issue.path[0];
    if (typeof first === 'string' && first !== 'global' && first !== '$comment' && first !== '$schema') {
      this.selection.set({ docId: issue.docId, kind: 'model', name: first });
    } else {
      this.selection.set({ docId: issue.docId, kind: 'document' });
    }
    this.revealRequest.update((r) => ({ issue, n: (r?.n ?? 0) + 1 }));
  }

  /** The issue last clicked, to be shown in the forms; `n` counts the clicks, so the same issue clicked again shows again. */
  readonly revealRequest = signal<{ issue: DocIssue; n: number } | undefined>(undefined);

  /** Whether the issue last clicked is at or below `path`: a card there opens, so the issue can be seen. */
  revealsInside(path: Path): boolean {
    const issue = this.revealRequest()?.issue;
    return !!issue && issue.docId === this.active()?.id && issue.path.length >= path.length && path.every((k, i) => issue.path[i] === k);
  }

  /** An issue with no place in the forms (a key the forms don't edit): its line in the JSON view. */
  showInJson(path: Path): void {
    this.focusPath.set([...path]);
  }

  issuesAt(path: Path, exact = false): Issue[] {
    return this.issues().filter(
      (i) => (exact ? i.path.length === path.length : i.path.length >= path.length) && path.every((k, ix) => i.path[ix] === k),
    );
  }

  // ---- Opening and closing

  /**
   * A new, unsaved metadata document in the format chosen (File → New, the New button): JSON, or a map for a
   * TypeScript or C# file. Save asks where, suggesting a name in that format.
   */
  newFile(format: DocFormat = 'json'): void {
    const doc =
      format === 'json'
        ? new MetadataDocument({ doc: newDocument() })
        : new MetadataDocument({ doc: {}, format, name: format === 'ts' ? NEW_TS_NAME : 'Json' });
    this.add([doc]);
    this.status.set(`New ${FORMAT_LABELS[format]} document`);
  }

  async open(): Promise<void> {
    for (const file of await host.openFile('Open validation metadata')) await this.openText(file.path, file.text);
  }

  async openPath(path: string): Promise<void> {
    try {
      const file = await host.readFile(path);
      await this.openText(file.path, file.text);
    } catch (e) {
      this.status.set(`Could not open ${path}: ${(e as Error).message}`);
    }
  }

  private async openText(path: string, text: string): Promise<void> {
    if (fileName(path).toLowerCase().endsWith(PROJECT_EXTENSION)) {
      // Another project replaces what's open (Open…, or File → Open Recent Project); the same one stays as it is.
      if (this.project()?.path.toLowerCase() === path.toLowerCase()) {
        this.status.set(`The project ${projectLabel(path)} is already open`);
        return;
      }
      if (this.documents().length && !(await this.closeAll())) return;
      await this.openProject(path);
      return;
    }
    const open = this.documents().find((d) => d.path()?.toLowerCase() === path.toLowerCase());
    if (open) {
      this.selection.set({ docId: open.id, kind: 'document' });
      this.status.set(`${fileName(path)} is already open`);
      return;
    }
    const docs = await this.parseDocuments(path, text);
    if (!docs.length) return;
    this.rememberDiskText(path, text);
    this.add(docs);
    if (!this.status().includes("doesn't parse")) {
      const migrated = docs.some((d) => d.migrated()) ? '; converted from the format before 0.4.0, not saved yet' : '';
      this.status.set(`Opened ${fileName(path)}${docs.length > 1 ? ` (${docs.length} metadata maps)` : ''}${migrated}`);
    }
    // The sources: from the project, or one found next to the file or above it; else as remembered for this file.
    if (this.project()) return;
    const projectPath = await host.findProject(path);
    if (projectPath) {
      await this.useProject(projectPath, false);
      return;
    }
    const remembered = JSON.parse(localStorage.getItem(SOURCES_KEY(path)) ?? '[]') as string[];
    const known = new Set(this.sourcePatterns().map((p) => p.pattern.toLowerCase()));
    const patterns = remembered.filter((p) => isPattern(p) && !known.has(p.toLowerCase()));
    const matches = patterns.length ? await host.expandPatterns(patterns) : [];
    if (matches.length) this.sourcePatterns.update((list) => [...list, ...matches]);
    const files = [...remembered.filter((p) => !isPattern(p)), ...matches.flatMap((m) => m.files)];
    const missing = unique(files).filter((p) => !this.sources().some((s) => s.path === p));
    if (missing.length) await this.loadSourcePaths(missing, false);
  }

  /**
   * A metadata file's maps, as documents: one for JSON, one per map in a TS or C# file. Empty when it has none. Maps in
   * the format before IdeaBlade Validation 0.4.0 are converted (MetadataDocument.migrate), not saved, and the file is
   * listed in the migration notice. Every way of opening a file comes through here, reloading it from disk too.
   */
  private async parseDocuments(path: string, text: string): Promise<MetadataDocument[]> {
    const docs = await this.readDocuments(path, text);
    if (docs.map((d) => d.migrate()).some(Boolean)) this.noteMigrated(path);
    return docs;
  }

  private async readDocuments(path: string, text: string): Promise<MetadataDocument[]> {
    const format = formatOf(path);
    if (format === 'ts') {
      const maps = await host.readTsMetadata(text, path);
      if (!maps.length) this.status.set(`${fileName(path)} has no validation metadata: the editor looks for \`const x: ModelValidationMetadataMap = { ... }\`.`);
      return maps.map((m) => new MetadataDocument({ path, format, name: m.name, doc: m.json, readOnly: m.readOnly, hasComments: m.hasComments }));
    }
    if (format === 'cs') {
      const maps = readCsMetadata(text);
      if (!maps.length) this.status.set(`${fileName(path)} has no validation metadata: the editor looks for a JSON string (a """ raw string or @"...") holding a metadata object.`);
      return maps.map((m) => new MetadataDocument({ path, format, name: m.name, doc: m.json, hasComments: m.hasComments }));
    }
    try {
      const parsed = JSON.parse(text) as Json;
      if (!isPlainObject(parsed)) throw new Error('The file is not a JSON object.');
      return [new MetadataDocument({ path, doc: parsed, text })];
    } catch (e) {
      const doc = new MetadataDocument({ path, doc: EMPTY, text });
      doc.setInvalid(text, (e as Error).message);
      this.status.set(`${fileName(path)} doesn't parse; fix it in the JSON view. ${(e as Error).message}`);
      return [doc];
    }
  }

  // ---- Files in the format before 0.4.0, converted when opened

  /**
   * The files converted from the format before IdeaBlade Validation 0.4.0 since the notice was last dismissed. Files
   * opened together (several chosen at once, a project's) go into the same notice.
   */
  private readonly migratedPaths = signal<string[]>([]);

  private noteMigrated(path: string): void {
    this.migratedPaths.update((paths) => unique([...paths, path]));
  }

  /**
   * The files the migration notice lists: those converted when opened that are still open and not saved since. Empty
   * when there are none, or the notice was dismissed.
   */
  readonly migratedFiles = computed(() =>
    this.migratedPaths().filter((p) => this.documents().some((d) => d.migrated() && d.path()?.toLowerCase() === p.toLowerCase())),
  );
  /** The notice about the converted files (lib/migrate.ts says what it says), shown above the forms until dismissed. */
  readonly migrationNotice = computed(() => {
    const files = this.migratedFiles();
    return files.length ? migrationMessage(files.map(fileName)) : undefined;
  });

  dismissMigrationNotice(): void {
    this.migratedPaths.set([]);
  }

  // ---- The project file (*.ivproj)

  /** Opens a project: its metadata files, its sources and its settings. */
  async openProject(projectPath: string): Promise<void> {
    if (!(await this.useProject(projectPath, true))) return;
    for (const file of this.project()!.metadata) {
      if (!this.documents().some((d) => d.path()?.toLowerCase() === file.toLowerCase())) await this.openPath(file);
    }
    await this.restoreSelection();
    this.status.set(`Opened the project ${projectLabel(projectPath)}`);
  }

  /** What selections are remembered by: the project file, or the first metadata file without one. */
  readonly workspaceKey = computed(() => this.project()?.path ?? this.documents()[0]?.path() ?? '');
  /**
   * Set once the files are open and the remembered selection is back, so opening them doesn't overwrite it; the
   * sidebar then scrolls to the selection (MetadataTree).
   */
  readonly selectionRestored = signal(false);

  /**
   * Selects what was selected when this project (or file) was last open, if it's still there. Otherwise the first
   * model in the list, so the sidebar doesn't end on whatever file happened to open last.
   */
  async restoreSelection(): Promise<void> {
    const docs = this.documents();
    const key = this.workspaceKey();
    const saved = key ? await host.getSelection(key) : undefined;
    const doc = saved?.path
      ? docs.find((d) => d.path()?.toLowerCase() === saved.path!.toLowerCase() && (d.name() ?? '') === (saved.name ?? ''))
      : undefined;
    if (doc && saved?.kind === 'model' && saved.model && isPlainObject(doc.doc()[saved.model])) {
      this.selection.set({ docId: doc.id, kind: 'model', name: saved.model });
    } else if (doc && saved?.kind === 'document') {
      this.selection.set({ docId: doc.id, kind: 'document' });
    } else if (docs.length) {
      const first = docs[0];
      const model = modelKeys(first.doc())[0];
      this.selection.set(model ? { docId: first.id, kind: 'model', name: model } : { docId: first.id, kind: 'document' });
    }
    this.selectionRestored.set(true);
  }

  /** Takes a project's sources and settings (and remembers it as the project in use). */
  private async useProject(projectPath: string, replaceSources: boolean): Promise<boolean> {
    let project: Project;
    try {
      project = await host.readProject(projectPath);
    } catch (e) {
      this.status.set(`Could not read the project ${projectPath}: ${(e as Error).message}`);
      return false;
    }
    try {
      this.rememberDiskText(projectPath, (await host.readFile(projectPath)).text);
    } catch {
      // read a moment ago: leave the check to the next read
    }
    this.project.set(project);
    this.closedMetadata.set([]);
    this.applyProjectSettings(project);
    if (replaceSources) this.sources.set([]);
    const ours = new Set((project.patterns ?? []).map((p) => p.pattern.toLowerCase()));
    this.sourcePatterns.set([...(project.patterns ?? []), ...(replaceSources ? [] : this.sourcePatterns().filter((p) => !ours.has(p.pattern.toLowerCase())))]);
    const missing = project.sourceFiles.filter((p) => !this.sources().some((s) => s.path === p));
    await this.loadSourcePaths(missing, false);
    this.status.set(`Using the project ${projectLabel(projectPath)}`);
    return true;
  }

  private applyProjectSettings(project: Project): void {
    const settings = { ...this.settings(), customValidators: project.otherValidators, camelCase: project.camelCase };
    this.settings.set(settings);
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    this.regexTests.set(project.regexTests ?? {});
  }

  /** Saves the project file, or creates one next to the selected metadata file. */
  async saveProject(): Promise<boolean> {
    let path = this.project()?.path;
    if (!path) {
      const active = this.active()?.path();
      path = await host.chooseProjectPath(active ? active.replace(/[\\/][^\\/]*$/, '') : undefined);
      if (!path) return false;
    } else if (!(await this.checkBeforeWrite(path))) {
      return false;
    }
    try {
      const saved = await host.writeProject(path, this.projectState());
      this.project.set(saved);
      this.sourcePatterns.set(saved.patterns ?? []);
      this.closedMetadata.set([]); // saved: the closed files are out of it now
      this.rememberDiskText(path, (await host.readFile(path)).text);
    } catch (e) {
      this.status.set(`Could not save the project: ${(e as Error).message}`);
      return false;
    }
    this.afterSourcesChanged(false);
    this.status.set(`Saved the project ${projectLabel(path)}`);
    return true;
  }

  private add(docs: MetadataDocument[]): void {
    if (!docs.length) return;
    this.documents.set([...this.documents(), ...docs]);
    // A closed file opened again is back in the project.
    const opened = new Set(docs.map((d) => d.path()?.toLowerCase()));
    this.closedMetadata.update((closed) => closed.filter((p) => !opened.has(p.toLowerCase())));
    const first = docs[0];
    const model = modelKeys(first.doc())[0];
    this.selection.set(model ? { docId: first.id, kind: 'model', name: model } : { docId: first.id, kind: 'document' });
  }

  async closeDocument(id = this.active()?.id): Promise<void> {
    const doc = id ? this.document(id) : undefined;
    if (!doc) return;
    const docPath = doc.path();
    const lastOfFile = !this.documents().some((d) => d !== doc && !!docPath && d.path()?.toLowerCase() === docPath.toLowerCase());
    const removals = lastOfFile ? this.removalsIn(docPath) : [];
    if (doc.dirty() || removals.length) {
      const detail = removals.length
        ? `${docPath}: removing ${removals.map((r) => r.name).join(', ')}${doc.dirty() ? ', and changes to ' + doc.name() : ''}`
        : (docPath ?? 'Untitled');
      const choice = await host.confirm(`Save the changes to ${removals.length ? doc.fileLabel() : doc.label()}?`, detail, ['Save', "Don't save", 'Cancel']);
      if (choice === 2 || (choice === 0 && !(await this.save(doc)))) return;
    }
    if (lastOfFile && docPath) this.forgetRemovals(docPath); // not saved: the maps stay in the file
    const rest = this.documents().filter((d) => d !== doc);
    this.documents.set(rest);
    if (this.selection()?.docId === id) this.selection.set(rest[0] ? { docId: rest[0].id, kind: 'document' } : undefined);
    // Closing a file takes it out of the project (once no other map from the same TS or C# file is still open).
    const path = doc.path();
    if (path && this.project() && !rest.some((d) => d.path()?.toLowerCase() === path.toLowerCase())) {
      this.closedMetadata.update((closed) => unique([...closed, path]));
      this.status.set(`Closed ${fileName(path)}; saving the project takes it out of ${projectLabel(this.project()!.path)}`);
    }
  }

  /** Closes the project: its files and sources, after asking about unsaved changes. Nothing is open after it, nor next time. */
  async closeProject(): Promise<void> {
    const project = this.project();
    if (!project || !(await this.closeAll())) return;
    host.projectClosed();
    this.status.set(`Closed the project ${projectLabel(project.path)}`);
  }

  // ---- Saving

  /** Saves a document in its own format: the JSON file, or the map's place in its TS or C# file. */
  async save(doc = this.active()): Promise<boolean> {
    if (!doc) return false;
    if (doc.readOnly()) {
      this.status.set(`${doc.label()} can't be saved from here: ${doc.readOnly()}`);
      return false;
    }
    const path = doc.path();
    if (!path) return this.saveAs(doc);
    // Don't overwrite changes made to the file outside the editor without asking.
    if (!(await this.checkBeforeWrite(path))) return false;
    const format = doc.format();
    if (format === 'json') {
      const text = doc.jsonFileText(doc.invalidText()?.text);
      await host.saveFile(path, text);
      this.rememberDiskText(path, text);
      doc.markSaved(text);
    } else {
      if (doc.invalidText()) {
        this.status.set(`Fix the JSON of ${doc.label()} first: it doesn't parse.`);
        return false;
      }
      if (doc.hasComments() && doc.dirty()) {
        const choice = await host.confirm(
          `Comments inside ${doc.label()} will be lost`,
          'The editor rewrites the metadata object and can\'t keep comments inside it. Comments above it, and the rest of the file, stay. Use $comment to keep notes in the metadata itself.',
          ['Save anyway', 'Cancel'],
        );
        if (choice !== 0) return false;
      }
      try {
        const current = await host.readFile(path);
        let text = doc.dirty() ? await this.writeMap(current.text, doc) : current.text;
        text = await this.applyRemovals(text, path);
        await host.saveFile(path, text);
        this.rememberDiskText(path, text);
        doc.newInFile.set(false);
        this.forgetRemovals(path);
      } catch (e) {
        this.status.set(`Could not save ${doc.label()}: ${(e as Error).message}`);
        return false;
      }
      doc.hasComments.set(false);
      doc.markSaved();
    }
    this.afterSave(doc);
    return true;
  }

  /**
   * A TS or C# metadata file as saving would write it now: the file as last read or saved, with each of its open maps
   * (a file can hold several) that has unsaved changes written the way Save writes them. Imports, usings and the rest of
   * the file are as they are. Undefined for JSON documents.
   */
  async fileText(doc: MetadataDocument): Promise<string | undefined> {
    const path = doc.path();
    if (doc.format() === 'json') return undefined;
    // Not saved yet: the new file Save as would write, named as it suggests.
    if (!path) {
      return doc.format() === 'ts'
        ? host.newTsMetadata(NEW_TS_NAME, doc.doc())
        : newCsMetadataFile(pascalCaseFromFile(NEW_FILE_NAMES.cs), doc.doc());
    }
    let text = this.diskText(path) ?? (await host.readFile(path)).text;
    // Only maps with unsaved changes, as only those are written: the others stay exactly as they are in the file.
    const maps = this.documents().filter(
      (d) => d.path()?.toLowerCase() === path.toLowerCase() && d.dirty() && !d.readOnly() && !d.invalidText(),
    );
    for (const d of maps) text = await this.writeMap(text, d);
    return this.applyRemovals(text, path);
  }

  /** The file's text without the maps removed from it (✕) and not saved yet. */
  private async applyRemovals(text: string, path: string): Promise<string> {
    for (const r of this.removalsIn(path)) {
      text = r.format === 'ts' ? await host.removeTsMetadata(text, path, r.name) : removeCsMetadata(text, r.name);
    }
    return text;
  }

  /**
   * A map's ✕ in the sidebar. A map made with Add map and not saved just goes. A map that's in its file is removed
   * after asking, and deleted from the file when the file is saved; until then the file shows as unsaved.
   */
  async removeMap(id: string): Promise<void> {
    const doc = this.document(id);
    const path = doc?.path();
    if (!doc || !path) return;
    if (doc.newInFile()) {
      this.removeNewMap(id);
      return;
    }
    const choice = await host.confirm(
      `Remove the map ${doc.name()} from ${doc.fileLabel()}?`,
      'It\'s deleted from the file when you save the file, with its rules. Until then, closing the file without saving keeps it.',
      ['Remove', 'Cancel'],
    );
    if (choice !== 0) return;
    this.removedMaps.update((all) => [...all, { path, format: doc.format(), name: doc.name()! }]);
    this.dropDocument(doc);
    this.status.set(`Removed the map ${doc.name()}; saving ${doc.fileLabel()} deletes it from the file`);
  }

  // ---- Printing the rules (File → Print Rules…, Export Rules as HTML… / PDF…)

  /**
   * Every open map's rules in plain English (lib/rule-statements.ts), merged as the checks see them, as a page of
   * their own (lib/rules-html.ts): printed, or saved as HTML or PDF. Unsaved changes are included: it's what the
   * editor shows.
   */
  async printRules(mode: PrintMode): Promise<void> {
    const docs = this.documents();
    if (!docs.length) {
      this.status.set('Nothing to print: open a metadata file first.');
      return;
    }
    const report = buildRulesReport(
      docs.map((d) => ({ label: d.label(), doc: d.doc() })),
      { kindOf: (type, property) => this.propertyKind(type, property), validators: this.validators() },
    );
    const project = this.project();
    const name = project ? fileName(project.path).replace(/\.ivproj$/i, '') : docs[0].fileLabel().replace(/\.[^.]+$/, '');
    const html = renderRulesHtml(report, { title: `Validation rules: ${name}` });
    try {
      const result = await host.printRules(mode, html, `${name} rules`);
      if (result.error) this.status.set(`Could not ${mode === 'print' ? 'print' : 'export'} the rules: ${result.error}`);
      else if (result.path) this.status.set(`Saved the rules to ${result.path}`);
      else if (result.done && mode === 'print') this.status.set('Opened the rules in a print preview: print from its toolbar, or with Ctrl+P');
    } catch (e) {
      this.status.set(`Could not ${mode === 'print' ? 'print' : 'export'} the rules: ${(e as Error).message}`);
    }
  }

  // ---- Moving model types and maps (dragging them in the sidebar)

  /** A model type can go to another map when both can be edited. */
  canMoveModel(fromId: string, name: string, toId: string): boolean {
    const from = this.document(fromId);
    const to = this.document(toId);
    return !!from && !!to && from !== to && !from.readOnly() && !to.readOnly() && isPlainObject(from.doc()[name]);
  }

  /**
   * Moves model type `name` to another map. When that map has the same model type, they're merged (lib/merge.ts), after
   * asking. Both maps then have unsaved changes; nothing is written until they're saved.
   */
  async moveModel(fromId: string, name: string, toId: string): Promise<void> {
    if (!this.canMoveModel(fromId, name, toId)) return;
    const from = this.document(fromId)!;
    const to = this.document(toId)!;
    const model = from.doc()[name] as JsonObject;
    const existing = to.doc()[name];
    let moved = model;
    if (isPlainObject(existing)) {
      const merge = mergeModel(existing, model);
      if (!(await this.confirmMerge(`${to.label()} already has ${name}. Merge them?`, [name], merge.kept, to.label()))) return;
      moved = merge.model;
    }
    to.setDoc({ ...to.doc(), [name]: moved });
    const { [name]: _, ...rest } = from.doc();
    from.setDoc(rest);
    this.selection.set({ docId: to.id, kind: 'model', name });
    this.status.set(`${isPlainObject(existing) ? 'Merged' : 'Moved'} ${name} into ${to.label()}; saving both files writes the move`);
  }

  /** A map (of a TS or C# file) can go to another file when both can be edited. */
  canMoveMap(fromId: string, toId: string): boolean {
    const from = this.document(fromId);
    const to = this.document(toId);
    if (!from || !to || from.readOnly() || from.format() === 'json' || !from.path()) return false;
    const toPath = to.path();
    return !toPath || toPath.toLowerCase() !== from.path()!.toLowerCase();
  }

  /**
   * Moves a TS or C# map to another file (the file `toId` is a map of). In a JSON file, or a TS or C# file with a map of
   * the same name, it's merged into that map, after asking when model types are shared; otherwise it becomes a new map
   * of that file, under its name. In its own file it goes like a map removed with its ✕ (when the file is saved); if
   * it was the file's only map, it's left empty there instead, so the file still has one.
   */
  async moveMap(fromId: string, toId: string): Promise<void> {
    if (!this.canMoveMap(fromId, toId)) return;
    const from = this.document(fromId)!;
    const toAny = this.document(toId)!;
    const name = from.name()!;
    const toPath = toAny.path();
    const toMaps = toPath ? this.documents().filter((d) => d.path()?.toLowerCase() === toPath.toLowerCase()) : [toAny];
    let target = toAny.format() === 'json' || !toPath ? toAny : toMaps.find((d) => d.name() === name);
    if (target) {
      if (target.readOnly()) {
        this.status.set(`${target.label()} can't be edited here: ${target.readOnly()}`);
        return;
      }
      const merge = mergeMaps(target.doc(), from.doc());
      if (merge.merged.length && !(await this.confirmMerge(`${target.label()} already has ${merge.merged.join(', ')}. Merge the map ${name} into it?`, merge.merged, merge.kept, target.label()))) return;
      target.setDoc(merge.map);
    } else {
      target = new MetadataDocument({ path: toPath, format: toAny.format(), name, doc: from.doc(), newInFile: true });
      try {
        await this.writeMap(this.diskText(toPath!) ?? (await host.readFile(toPath!)).text, target); // checks the name there
      } catch (e) {
        this.status.set(`Can't move ${name} to ${toAny.fileLabel()}: ${(e as Error).message}`);
        return;
      }
      const docs = this.documents();
      const after = docs.indexOf(toMaps[toMaps.length - 1]) + 1;
      this.documents.set([...docs.slice(0, after), target, ...docs.slice(after)]);
    }
    // Out of its own file.
    const fromPath = from.path()!;
    const stays = this.documents().some((d) => d !== from && d !== target && d.path()?.toLowerCase() === fromPath.toLowerCase());
    let left = '';
    if (from.newInFile()) {
      this.dropDocument(from);
    } else if (stays) {
      this.removedMaps.update((all) => [...all, { path: fromPath, format: from.format(), name }]);
      this.dropDocument(from);
    } else {
      from.setDoc({});
      left = `; it was the only map in ${from.fileLabel()}, so it's left empty there`;
    }
    this.selection.set({ docId: target.id, kind: 'document' });
    this.status.set(`Moved the map ${name} to ${target.fileLabel()}${left}; saving both files writes the move`);
  }

  /** Asks before merging: which model types, and the settings where the target's value stays. */
  private async confirmMerge(message: string, models: string[], kept: string[], target: string): Promise<boolean> {
    const shown = kept.slice(0, 10).join(', ') + (kept.length > 10 ? `, and ${kept.length - 10} more` : '');
    const detail = [
      `The rules of ${models.join(', ')} are combined (a rule that's in both is kept once), and properties are merged property by property.`,
      kept.length ? `Where both set these differently, ${target}'s value stays: ${shown}.` : 'No setting differs between them.',
      'Nothing is written until you save.',
    ].join('\n\n');
    return (await host.confirm(message, detail, ['Merge', 'Cancel'])) === 0;
  }

  /** Takes a document out of the list, selecting the one before it if it was selected. */
  private dropDocument(doc: MetadataDocument): void {
    const docs = this.documents();
    const index = docs.indexOf(doc);
    const rest = docs.filter((d) => d !== doc);
    this.documents.set(rest);
    if (this.selection()?.docId === doc.id) {
      const next = rest[Math.max(0, index - 1)];
      this.selection.set(next ? { docId: next.id, kind: 'document' } : undefined);
    }
  }

  /** A TS or C# file's text with this map in it: rewritten where it is, or added (a map made with Add map). */
  private async writeMap(text: string, d: MetadataDocument): Promise<string> {
    const path = d.path()!;
    const name = d.name()!;
    if (d.format() === 'ts') {
      return d.newInFile() ? host.insertTsMetadata(text, path, name, d.doc()) : host.writeTsMetadata(text, path, name, d.doc());
    }
    return d.newInFile() ? insertCsMetadata(text, name, d.doc()) : writeCsMetadata(text, name, d.doc());
  }

  /**
   * Removes a map made with Add map that hasn't been saved into its file yet (its ✕): it's only in the editor, so it
   * just goes, rules and all, without asking. The selection moves to the file's previous map.
   */
  removeNewMap(id: string): void {
    const doc = this.document(id);
    if (!doc?.newInFile()) return;
    this.dropDocument(doc);
    this.status.set(`Removed the new map ${doc.name()}`);
  }

  /**
   * Adds another, empty metadata map to a saved TS or C# file (Add map in the sidebar), named `name`: a new exported
   * constant in TS, a new string constant in the same class in C#. It's written into the file when it's saved. False,
   * with the reason in the status bar, when the name can't be used.
   */
  async addMap(fileDoc: MetadataDocument, name: string): Promise<boolean> {
    const path = fileDoc.path();
    const format = fileDoc.format();
    name = name.trim();
    if (!path || format === 'json' || !name) return false;
    const siblings = this.documents().filter((d) => d.path()?.toLowerCase() === path.toLowerCase());
    if (siblings.some((d) => d.name() === name)) {
      this.status.set(`${fileName(path)} already has a map named ${name}`);
      return false;
    }
    const doc = new MetadataDocument({ path, format, name, doc: {}, newInFile: true });
    try {
      // Checks the name against the file as it is (a valid name, not one the file already uses).
      await this.writeMap(this.diskText(path) ?? (await host.readFile(path)).text, doc);
    } catch (e) {
      this.status.set((e as Error).message);
      return false;
    }
    const docs = this.documents();
    const after = docs.indexOf(siblings[siblings.length - 1]) + 1;
    this.documents.set([...docs.slice(0, after), doc, ...docs.slice(after)]);
    this.selection.set({ docId: doc.id, kind: 'document' });
    this.status.set(`Added the map ${name} to ${fileName(path)}; saving writes it into the file`);
    return true;
  }

  /** Saves a document to a new file; the extension picks the format: .json, .ts or .cs. */
  async saveAs(doc = this.active()): Promise<boolean> {
    if (!doc) return false;
    if (doc.invalidText()) {
      this.status.set(`Fix the JSON of ${doc.label()} first: it doesn't parse.`);
      return false;
    }
    const current = doc.path();
    const suggestion = current ?? NEW_FILE_NAMES[doc.format()];
    // A new file starts in the folder last saved to, else the project's (the main process picks).
    const projectDir = this.project()?.path.replace(/[\\/][^\\/]*$/, '');
    const path = await host.chooseSavePath(suggestion, projectDir);
    if (!path) return false;
    if (current && path.toLowerCase() === current.toLowerCase() && formatOf(path) === doc.format()) return this.save(doc);
    const format = formatOf(path);
    let text: string;
    let name: string | undefined;
    if (format === 'ts') {
      const pascal = pascalCaseFromFile(path);
      name = pascal[0].toLowerCase() + pascal.slice(1);
      text = await host.newTsMetadata(name, doc.doc());
    } else if (format === 'cs') {
      text = newCsMetadataFile(pascalCaseFromFile(path), doc.doc());
      name = 'Json';
    } else {
      text = stringify(doc.doc());
    }
    await host.saveFile(path, text);
    this.rememberDiskText(path, text);
    doc.path.set(path);
    doc.format.set(format);
    doc.name.set(name);
    doc.readOnly.set(undefined);
    doc.hasComments.set(false);
    doc.markSaved(format === 'json' ? text : undefined);
    this.afterSave(doc);
    this.rememberSources();
    return true;
  }

  /**
   * File → Discard All Unsaved Changes: after asking, every file with unsaved changes is read again from disk (as when
   * it changed outside the editor and you chose Reload): its maps as saved, maps removed or moved away back, maps added
   * since gone. The project file too, with its list of files, sources and settings. Untitled documents with changes close.
   */
  async discardAll(): Promise<void> {
    if (!this.dirty()) return;
    const project = this.projectDirty() ? this.project() : undefined;
    const paths = unique([
      ...this.documents().filter((d) => d.dirty() && d.path()).map((d) => d.path()!),
      ...this.removedMaps().map((r) => r.path),
    ]);
    const untitled = this.documents().filter((d) => d.dirty() && !d.path());
    const what = [
      ...paths.map((p) => fileName(p)),
      ...untitled.map((d) => `${d.label()} (${FORMAT_LABELS[d.format()]}, not saved yet: it closes)`),
      ...(project ? [`the project ${projectLabel(project.path)}`] : []),
    ];
    const choice = await host.confirm(
      'Discard all unsaved changes?',
      `Read again from disk, as last saved:\n${what.map((w) => `• ${w}`).join('\n')}\n\nThis can't be undone.`,
      ['Discard', 'Cancel'],
    );
    if (choice !== 0) return;
    // The project first: it says which metadata files are open, and its settings and test values.
    if (project) await this.discardFile(project.path);
    for (const path of paths) await this.discardFile(path);
    for (const doc of untitled) this.dropDocument(doc);
    this.status.set(`Discarded the unsaved changes (${what.length} ${what.length === 1 ? 'file' : 'files'})`);
  }

  private async discardFile(path: string): Promise<void> {
    try {
      await this.reloadFromDisk(path, (await host.readFile(path)).text);
    } catch (e) {
      this.status.set(`Could not read ${fileName(path)} again: ${(e as Error).message}`);
    }
  }

  async saveAll(): Promise<void> {
    for (const doc of this.documents().filter((d) => d.dirty())) {
      if (!(await this.save(doc))) return;
    }
    for (const path of unique(this.removedMaps().map((r) => r.path))) {
      const doc = this.documents().find((d) => d.path()?.toLowerCase() === path.toLowerCase());
      if (doc && !(await this.save(doc))) return;
    }
    // After the documents, so a new file saved under its name is in the project's list.
    if (this.projectDirty()) await this.saveProject();
  }

  private afterSave(doc: MetadataDocument): void {
    const errors = this.allIssues().filter((i) => i.docId === doc.id && i.severity === 'error').length;
    this.status.set(`Saved ${doc.label()}${errors ? ` with ${errors} error${errors === 1 ? '' : 's'}` : ''}`);
    void this.saveRegexTestsToProject();
  }

  /** True when nothing is unsaved, or the user saved or discarded each document's changes. */
  /**
   * Closes every document, the project and its sources, after asking about unsaved changes (false: cancelled).
   * Before another project opens, so its files don't mix with this one's.
   */
  private async closeAll(): Promise<boolean> {
    if (!(await this.confirmDiscard())) return false;
    this.selectionRestored.set(false); // the next project's own selection comes back when it's open
    this.selection.set(undefined);
    this.documents.set([]);
    this.removedMaps.set([]);
    this.project.set(undefined);
    this.closedMetadata.set([]);
    this.sources.set([]);
    this.sourcePatterns.set([]);
    this.regexTests.set(loadRegexTests());
    this.diskTexts.clear();
    this.migratedPaths.set([]);
    return true;
  }

  async confirmDiscard(): Promise<boolean> {
    for (const doc of this.documents().filter((d) => d.dirty())) {
      const choice = await host.confirm(`Save the changes to ${doc.label()}?`, doc.path() ?? 'Untitled', ['Save', "Don't save", 'Cancel']);
      if (choice === 2) return false;
      if (choice === 0 && !(await this.save(doc))) return false;
    }
    for (const path of unique(this.removedMaps().map((r) => r.path))) {
      const doc = this.documents().find((d) => d.path()?.toLowerCase() === path.toLowerCase());
      if (!doc) continue;
      const names = this.removalsIn(path).map((r) => r.name).join(', ');
      const choice = await host.confirm(`Save the changes to ${doc.fileLabel()}?`, `${path}: removing ${names}`, ['Save', "Don't save", 'Cancel']);
      if (choice === 2) return false;
      if (choice === 0 && !(await this.save(doc))) return false;
    }
    if (this.projectDirty()) {
      const project = this.project()!;
      const choice = await host.confirm('Save the changes to the project?', `${project.path}: its metadata files, sources or settings changed.`, ['Save', "Don't save", 'Cancel']);
      if (choice === 2) return false;
      if (choice === 0 && !(await this.saveProject())) return false;
    }
    return true;
  }

  // ---- Sources

  async addSources(): Promise<void> {
    const files = await host.openSources();
    for (const file of files) this.replaceSource(parseSource(file.path, file.text, this.settings(), file));
    this.afterSourcesChanged();
  }

  async loadSourcePaths(paths: string[], remember = true): Promise<void> {
    for (const path of paths) {
      try {
        const file = await host.readFile(path);
        this.replaceSource(parseSource(file.path, file.text, this.settings(), file));
      } catch (e) {
        this.replaceSource({ path, kind: 'breeze', models: [], error: (e as Error).message, loadedAt: Date.now() });
      }
    }
    this.afterSourcesChanged(remember);
  }

  async reloadSources(): Promise<void> {
    // The patterns again first, so files added or removed since are taken in.
    const patterns = this.sourcePatterns().map((p) => p.pattern);
    if (patterns.length) await this.applyPatternMatches(await host.expandPatterns(patterns), false);
    await this.loadSourcePaths(this.sources().map((s) => s.path));
    this.status.set('Reloaded the sources');
  }

  // ---- Source patterns: a folder of sources (`C:\app\dtos\**\*.{ts,cs}`), its files loaded, new ones as they appear

  /**
   * The source patterns in use, absolute, with the files each matches now: the project's, or remembered with the
   * metadata files without one. Their files are loaded as sources, and listed under them in the sidebar.
   */
  readonly sourcePatterns = signal<PatternMatch[]>([]);

  /** The files a pattern matches, lower-cased: they come and go with it, not one by one. */
  private readonly patternFiles = computed(() => new Set(this.sourcePatterns().flatMap((p) => p.files.map((f) => f.toLowerCase()))));

  /** Whether a loaded source is there because a pattern matches it. */
  fromPattern(path: string): boolean {
    return this.patternFiles().has(path.toLowerCase());
  }

  /** The sources as the project file lists them: the patterns, then each file no pattern matches. */
  readonly sourceEntries = computed(() => [
    ...this.sourcePatterns().map((p) => p.pattern),
    ...this.sources()
      .map((s) => s.path)
      .filter((p) => !this.fromPattern(p)),
  ]);

  /** The folder relative patterns are taken from: the project's, else the first metadata file's. */
  patternBaseDir(): string | undefined {
    const file = this.project()?.path ?? this.documents().find((d) => d.path())?.path();
    return file?.replace(/[\\/][^\\/]*$/, '');
  }

  /** A pattern as shown and edited: relative to the project's folder (forward slashes) when it's in it. */
  patternLabel(pattern: string): string {
    const base = this.patternBaseDir();
    const slash = (p: string) => p.replace(/\\/g, '/');
    if (base && slash(pattern).toLowerCase().startsWith(slash(base).toLowerCase() + '/')) return slash(pattern).slice(base.length + 1);
    return pattern;
  }

  /** Add folder: asks for a folder, and adds its TS and C# files, in it and its subfolders, as a pattern. */
  async addSourceFolder(): Promise<void> {
    const dir = await host.chooseSourceFolder(this.patternBaseDir());
    if (!dir) return;
    const sep = dir.includes('\\') ? '\\' : '/';
    await this.addPattern(`${dir.replace(/[\\/]+$/, '')}${sep}**${sep}*.{ts,cs}`);
  }

  /** Adds a source pattern (a relative one is taken from the project's folder) and loads the files it matches. */
  async addPattern(text: string): Promise<boolean> {
    if (!text.trim()) return false;
    const [match] = await host.expandPatterns([text.trim()], this.patternBaseDir());
    if (this.sourcePatterns().some((p) => p.pattern.toLowerCase() === match.pattern.toLowerCase())) {
      this.status.set(`${this.patternLabel(match.pattern)} is a source already`);
      return false;
    }
    this.sourcePatterns.update((list) => [...list, match]);
    await this.loadPatternFiles(match.files);
    this.status.set(`Added ${this.patternLabel(match.pattern)}: ${filesCount(match.files.length)}${match.files.length ? '' : ' yet'}; new files are picked up as they appear`);
    return true;
  }

  /** Changes a pattern: the files only the old one matched go, the new one's come. */
  async changePattern(old: string, text: string): Promise<boolean> {
    if (!text.trim()) return false;
    const [match] = await host.expandPatterns([text.trim()], this.patternBaseDir());
    if (match.pattern.toLowerCase() === old.toLowerCase()) return true;
    if (this.sourcePatterns().some((p) => p.pattern.toLowerCase() === match.pattern.toLowerCase())) {
      this.status.set(`${this.patternLabel(match.pattern)} is a source already`);
      return false;
    }
    const before = this.patternFiles();
    this.sourcePatterns.update((list) => list.map((p) => (p.pattern === old ? match : p)));
    this.dropUnmatched(before);
    await this.loadPatternFiles(match.files);
    this.status.set(`Changed the pattern: ${filesCount(match.files.length)}`);
    return true;
  }

  /** Removes a pattern and the sources only it matched. */
  removePattern(pattern: string): void {
    const before = this.patternFiles();
    this.sourcePatterns.update((list) => list.filter((p) => p.pattern !== pattern));
    this.dropUnmatched(before);
    this.afterSourcesChanged();
  }

  /** Each pattern's files now (a folder changed, or Reload sources): loads the new ones and drops those that are gone. */
  private async applyPatternMatches(matches: PatternMatch[], report = true): Promise<void> {
    const current = new Map(matches.map((m) => [m.pattern.toLowerCase(), m]));
    const before = this.patternFiles();
    this.sourcePatterns.update((list) => list.map((p) => current.get(p.pattern.toLowerCase()) ?? p));
    const removed = this.sources().filter((s) => before.has(s.path.toLowerCase()) && !this.fromPattern(s.path)).map((s) => s.path);
    this.dropUnmatched(before);
    const added = this.sourcePatterns()
      .flatMap((p) => p.files)
      .filter((p) => !this.sources().some((s) => s.path.toLowerCase() === p.toLowerCase()));
    if (added.length) await this.loadSourcePaths(unique(added), false);
    else if (removed.length) this.afterSourcesChanged(false);
    if (report && (added.length || removed.length)) {
      const names = (list: string[]) => list.map(fileName).join(', ');
      this.status.set([added.length ? `New: ${names(added)}` : '', removed.length ? `Gone: ${names(removed)}` : ''].filter(Boolean).join(' · '));
    }
  }

  /** Drops the sources a pattern matched before (`before`) and none matches now. */
  private dropUnmatched(before: ReadonlySet<string>): void {
    this.sources.set(this.sources().filter((s) => !before.has(s.path.toLowerCase()) || this.fromPattern(s.path)));
  }

  private async loadPatternFiles(files: string[]): Promise<void> {
    const missing = files.filter((p) => !this.sources().some((s) => s.path.toLowerCase() === p.toLowerCase()));
    await this.loadSourcePaths(missing);
  }

  removeSource(path: string): void {
    this.sources.set(this.sources().filter((s) => s.path !== path));
    this.afterSourcesChanged();
  }

  private replaceSource(source: ModelSource): void {
    const list = this.sources();
    const index = list.findIndex((s) => s.path === source.path);
    this.sources.set(index < 0 ? [...list, source] : list.map((s, i) => (i === index ? source : s)));
  }

  private afterSourcesChanged(remember = true): void {
    // Watching follows watchedPaths (the constructor's effect); only the per-user memory needs a nudge here.
    if (remember) this.rememberSources();
  }

  /**
   * Without a project file, each open file remembers the sources for this user, so opening it again brings them back.
   * With one, the project file holds them (and shows unsaved changes instead).
   */
  private rememberSources(): void {
    if (this.project()) return;
    const paths = JSON.stringify(this.sourceEntries());
    for (const file of new Set(this.documents().map((d) => d.path()).filter((p): p is string => !!p))) {
      localStorage.setItem(SOURCES_KEY(file), paths);
    }
  }

  // ---- Settings

  updateSettings(change: Partial<Settings>): void {
    const settings = { ...this.settings(), ...change };
    this.settings.set(settings);
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    if (change.camelCase !== undefined) void this.reloadSources();
  }
}

function loadSettings(): Settings {
  const defaults: Settings = { customValidators: [], camelCase: true, theme: 'dark' };
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') };
  } catch {
    return defaults;
  }
}

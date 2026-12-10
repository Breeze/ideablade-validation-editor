import { ChangeDetectionStrategy, Component, Injector, afterNextRender, computed, effect, inject, input, output, signal, untracked, viewChildren } from '@angular/core';

import { validatorChoices } from '../../../lib/catalog';
import { type GroupEntry, type Json, type Path, type RuleEntry, type RuleLocation, isGroup, moveItem, moveRuleTo } from '../../../lib/doc';
import { regexTestKey, regexTestsMove } from '../../../lib/regex';
import { matchesWords, ruleText, searchWords } from '../../../lib/rule-search';
import { EditorStore } from '../../services/editor-store';
import { RULE_DRAG_TYPE, RuleDrag } from '../../services/rule-drag';
import { commentText, commentValue } from '../../shared/ids-and-comments';
import { type ComboOption, Combobox } from '../combobox/combobox';
import { InlineIssues } from '../inline-issues/inline-issues';
import { type MoveTarget, RuleEditor } from '../rule-editor/rule-editor';
import { newRule } from './new-rule';

/** What a group's rules are to match while its parent list is searched: the words, and the group's own text. */
export interface RuleFilter {
  words: string[];
  context: string;
}

/** The rules in a list, those in its groups included. */
function countRules(rules: readonly RuleEntry[]): number {
  return rules.reduce((n, r) => n + (isGroup(r) ? (Array.isArray(r.rules) ? r.rules.length : 0) : 1), 0);
}

/**
 * A list of rules (a `rules` array): the global rules (document editor), a model's model-level rules (model
 * editor), a property's rules (property editor), or the rules of a group. Each rule gets a rule editor; a group
 * (`{ group, rules }`) is shown as a box with its name, `$comment` and a rule list of its own (groups can't nest,
 * so that one has no "Add group"). Adding, moving and removing rules and groups edits the array in the EditorStore.
 * A `searchable` list (the model-level and global rules) has "Find rules…" above its rules, which narrows them, and
 * its groups' rules, to those that match (see rule-search.ts).
 *
 * Rules move into a group, out of one and between groups of the same list by dragging (the handle on each rule) or by
 * "Move to group…" on the rule (see moveRuleTo()). The list and its groups' lists are separate components: the
 * RuleDrag service holds the rule being dragged, and a list takes a drop only from its own container. Moving a rule
 * changes its error key, which the checks then check again like any other edit.
 */
@Component({
  selector: 'app-rule-list',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [InlineIssues, RuleEditor, Combobox],
  templateUrl: './rule-list.html',
  styleUrl: './rule-list.css',
})
export class RuleList {
  private readonly store = inject(EditorStore);
  /** Where the `rules` array is in the document. */
  readonly path = input.required<Path>();
  /** The model type the rules belong to; undefined for the global rules. */
  readonly modelType = input<string>();
  /** Set for a property's rules; undefined for model-level and global rules. */
  readonly propertyName = input<string>();
  /** True for the list inside a group, which can't have groups of its own. */
  readonly inGroup = input(false);
  /** Whether the list has a search field above its rules (the model-level and global rules). */
  readonly searchable = input(false);
  /** For a group's list while its parent list is searched: what the group's rules are to match. */
  readonly filter = input<RuleFilter>();
  /** For a group's list: the group's index in its parent list. */
  readonly groupIndex = input<number>();
  /** A rule or group was added here or in a group, which ends the search (it would most likely hide it). */
  readonly added = output<void>();

  private readonly drag = inject(RuleDrag);
  /** Where a dragged rule would go if dropped now: before or after the entry at `index`, into the group there, or at the end. */
  readonly dropAt = signal<{ index: number; place: 'before' | 'after' | 'into' } | 'end' | null>(null);

  /** What's typed in the "validator…" field, until it's added. */
  readonly newName = signal('');
  /** What's typed in "Find rules…". */
  readonly query = signal('');
  private readonly ruleEditors = viewChildren(RuleEditor);
  private readonly groupLists = viewChildren(RuleList);
  private readonly groupNameFields = viewChildren<Combobox>('groupName');
  private readonly injector = inject(Injector);

  constructor() {
    // Another model type in the same editor: start it without a search.
    effect(() => {
      this.modelType();
      untracked(() => this.query.set(''));
    });
  }

  /** The rules and groups, or none while the path holds no array. */
  readonly rules = computed(() => {
    const value = this.store.get(this.path());
    return (Array.isArray(value) ? value : []) as RuleEntry[];
  });
  /** The words searched for (this list's own search, or its parent's) and what they may also match, a group's name. */
  private readonly search = computed<RuleFilter>(() =>
    this.searchable() ? { words: searchWords(this.query()), context: '' } : (this.filter() ?? { words: [], context: '' }),
  );
  readonly filtering = computed(() => this.search().words.length > 0);
  /**
   * The rules and groups that show, with their index in the array: all of them, or while searching the rules whose
   * text (see ruleText()), with their group's name, has every word, and the groups that have such rules (with a
   * filter for their own list) or whose name or $comment has them all (shown in full).
   */
  readonly items = computed(() => {
    const { words, context } = this.search();
    const all = this.rules().map((rule, index) => ({ rule, index, filter: undefined as RuleFilter | undefined }));
    if (!words.length) return all;
    return all.filter((item) => {
      const text = context + '\n' + ruleText(item.rule);
      if (matchesWords(text, words)) return true;
      if (!isGroup(item.rule) || !Array.isArray(item.rule.rules)) return false;
      item.filter = { words, context: text };
      return item.rule.rules.some((r) => matchesWords(text + '\n' + ruleText(r), words));
    });
  });
  /** The number of rules, those in groups included (for the search's "3 of 12"). */
  readonly ruleCount = computed(() => countRules(this.rules()));
  /** The number of rules that show while searching. */
  readonly matchCount = computed(() => {
    const { words } = this.search();
    return this.items().reduce((n, item) => {
      if (!isGroup(item.rule)) return n + 1;
      const rules = Array.isArray(item.rule.rules) ? item.rule.rules : [];
      if (!item.filter) return n + countRules(rules);
      return n + rules.filter((r) => matchesWords(item.filter!.context + '\n' + ruleText(r), words)).length;
    }, 0);
  });
  /** Every validator the editor offers (built-in, the application's, those named in the settings), for the "validator…" field. */
  readonly validatorNames = this.store.validatorNames;
  /** The validators as choices: what each is for, and ⚠ on those not meant for this property's kind of value. */
  readonly validatorChoices = computed(() => validatorChoices(this.store.validators(), this.store.propertyKind(this.modelType(), this.propertyName())));
  /**
   * The group names used in any open map, for the group name field: names aren't unique (one group across model types
   * runs or shows their rules together), and picking one keeps them consistent where typing might not. Each says where
   * it's used.
   */
  private readonly groupNameOptions = computed(() =>
    this.store.groupNames().map(({ name, usedIn, count }) => ({
      option: { value: name, detail: usedIn.length > 3 ? `${usedIn.slice(0, 3).join(', ')} +${usedIn.length - 3}` : usedIn.join(', ') } as ComboOption,
      count,
    })),
  );

  /** The choices for a group named `name`: all the group names, but not its own while no other group has it (as it's being typed). */
  groupNameChoices(name: string): ComboOption[] {
    return this.groupNameOptions()
      .filter((o) => o.option.value !== name || o.count > 1)
      .map((o) => o.option);
  }
  readonly isGroup = isGroup;
  readonly comment = (rule: GroupEntry) => commentText(rule.$comment);

  /** A path below the list, e.g. `at(2, 'rules')`. */
  at(...keys: (string | number)[]): Path {
    return [...this.path(), ...keys];
  }

  /** Adds a rule for the typed validator name at the end (see newRule()) and clears the field. */
  add(): void {
    const name = this.newName().trim();
    if (!name) return;
    this.store.update(this.path(), [...this.rules(), newRule(name)] as Json);
    this.newName.set('');
    this.afterAdd();
  }

  /**
   * Adds an empty group at the end, without a name: the user names it, in its name field, which gets the focus. Until
   * then the checks report that the group needs a name.
   */
  addGroup(): void {
    this.store.update(this.path(), [...this.rules(), { group: '', rules: [] }] as Json);
    this.afterAdd();
    afterNextRender(() => this.groupNameFields().at(-1)?.focus(), { injector: this.injector });
  }

  /** Something was added here or in a group: ends the search, which would most likely hide it. */
  afterAdd(): void {
    this.query.set('');
    this.added.emit();
  }

  /** Enter in the search: unfolds the first rule that matches (in a group, if that comes first). */
  openFirst(): boolean {
    // A group's list unfiltered is a group whose own name matched: its first rule is the match.
    if (!this.filtering() && !this.inGroup()) return false;
    for (const item of this.items()) {
      if (isGroup(item.rule)) {
        const list = this.groupLists().find((l) => l.path()[l.path().length - 2] === item.index);
        if (list?.openFirst()) return true;
      } else {
        const editor = this.ruleEditors().find((e) => e.path()[e.path().length - 1] === item.index);
        if (editor) {
          editor.open.set(true);
          return true;
        }
      }
    }
    return false;
  }

  /** Esc in the search: clears it; with nothing in it, leaves the field. */
  clearSearch(event: Event): void {
    if (this.query()) {
      event.preventDefault();
      this.query.set('');
    } else {
      (event.target as HTMLInputElement).blur();
    }
  }

  /** Moves the rule or group at `index` up (-1) or down (1). */
  move(index: number, delta: number): void {
    this.store.update(this.path(), moveItem(this.rules(), index, index + delta) as Json);
  }

  remove(index: number): void {
    this.store.update(this.at(index), undefined);
  }

  /** Renames a group, taking its rules' values to try (see regexTestKey()) along. */
  setGroupName(index: number, name: string): void {
    const old = (this.rules()[index] as GroupEntry).group;
    this.store.update(this.at(index, 'group'), name);
    // The group is part of its rules' test values' keys: keep them with the rules.
    const from = regexTestKey(this.modelType(), this.propertyName(), old, undefined).replace(/#$/, '');
    const to = regexTestKey(this.modelType(), this.propertyName(), name, undefined).replace(/#$/, '');
    this.store.moveRegexTests((k) => (k === from || k.startsWith(from + '#') ? to + k.slice(from.length) : undefined));
  }

  setGroupComment(index: number, text: string): void {
    this.store.update(this.at(index, '$comment'), commentValue(text));
  }

  // Moving rules into, out of and between groups.

  /** The `rules` array moves happen in: this list's, or for a group's list its parent's. */
  readonly container = computed<Path>(() => (this.inGroup() ? this.path().slice(0, -2) : this.path()));
  /** This list's place in the container: undefined for the container's own list, else the group's index. */
  private readonly listGroup = computed(() => (this.inGroup() ? this.groupIndex() : undefined));
  /** Rules can be dragged and moved to a group except while searching, when their neighbours may be hidden. */
  readonly canMove = computed(() => !this.filtering());

  /** The container's rules and groups. */
  private containerRules(): RuleEntry[] {
    const value = this.store.get(this.container());
    return (Array.isArray(value) ? value : []) as RuleEntry[];
  }

  /** "Move to group…" for the rule at `index`: the container's other groups, and "No group" from inside a group. */
  readonly moveTargets = computed<readonly MoveTarget[]>(() => {
    if (!this.canMove()) return [];
    const value = this.store.get(this.container());
    const entries = (Array.isArray(value) ? value : []) as RuleEntry[];
    const targets: MoveTarget[] = this.inGroup() ? [{ label: 'No group', group: null }] : [];
    entries.forEach((entry, i) => {
      if (isGroup(entry) && i !== this.listGroup()) targets.push({ label: entry.group ? `Group ${entry.group}` : 'Group (no name)', group: i });
    });
    return targets;
  });

  /** Moves the rule at `index` here to the end of a group of the container, or (null) out of this group, right after it. */
  moveToGroup(index: number, group: number | null): void {
    const here = this.listGroup();
    if (group === null) {
      if (here !== undefined) this.moveRule({ group: here, index }, { index: here + 1 });
      return;
    }
    const target = this.containerRules()[group];
    const length = isGroup(target) && Array.isArray(target.rules) ? target.rules.length : 0;
    this.moveRule({ group: here, index }, { group, index: length });
  }

  /** Moves a rule within the container (see moveRuleTo()), taking its values to try along when its group changes. */
  private moveRule(from: RuleLocation, to: RuleLocation): void {
    const before = this.containerRules();
    const after = moveRuleTo(before, from, to);
    if (after === before || JSON.stringify(after) === JSON.stringify(before)) return;
    if (from.group !== to.group) this.moveTests(before, from, to);
    this.store.update(this.container(), after as Json);
  }

  /** A pattern rule moved to another group takes its values to try along (see regexTestsMove()); values already kept for the new place stay. */
  private moveTests(rules: readonly RuleEntry[], from: RuleLocation, to: RuleLocation): void {
    const move = regexTestsMove(rules, from, to, this.modelType(), this.propertyName());
    const tests = move && this.store.regexTests()[move.from];
    if (!move || !tests || this.store.regexTests()[move.to]) return;
    if (move.copy) this.store.setRegexTests(move.to, tests);
    else this.store.moveRegexTests((k) => (k === move.from ? move.to : undefined));
  }

  /** The handle of the rule at `index` was picked up. */
  dragStart(event: DragEvent, index: number): void {
    event.dataTransfer?.setData(RULE_DRAG_TYPE, '');
    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
    this.drag.dragged.set({ container: this.container(), from: { group: this.listGroup(), index } });
  }

  dragEnd(): void {
    this.drag.end();
    this.dropAt.set(null);
  }

  /** Whether the drop marker shows at the entry at `index`, in that place: only in the list the pointer is over. */
  isDrop(index: number, place: 'before' | 'after' | 'into'): boolean {
    const at = this.dropAt();
    return this.drag.over() === this && at !== null && at !== 'end' && at.index === index && at.place === place;
  }

  /** Whether the drop marker shows at the end of the list. */
  isDropEnd(): boolean {
    return this.drag.over() === this && this.dropAt() === 'end';
  }

  /** Whether the rule being dragged may be dropped here: one of the container's, while not searching. */
  private accepts(event: DragEvent): boolean {
    const dragged = this.drag.dragged();
    return !!dragged && this.canMove() && JSON.stringify(dragged.container) === JSON.stringify(this.container()) && !!event.dataTransfer?.types.includes(RULE_DRAG_TYPE);
  }

  /**
   * Over the entry at `index`: a rule takes the drop before or after it (by the half of it the pointer is in), a group
   * into it unless the pointer is at its very top or bottom edge, which puts the rule before or after the group.
   */
  dragOverEntry(event: DragEvent, index: number): void {
    if (!this.accepts(event)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const y = event.clientY - box.top;
    const place = isGroup(this.rules()[index])
      ? y < 8 ? 'before' : y > box.height - 8 ? 'after' : 'into'
      : y < box.height / 2 ? 'before' : 'after';
    const current = this.dropAt();
    if (current === null || current === 'end' || current.index !== index || current.place !== place) this.dropAt.set({ index, place });
    this.drag.over.set(this);
  }

  /** Over the list but no entry (its empty space, "No rules.", the add row): the drop goes at the end. */
  dragOverList(event: DragEvent): void {
    if (!this.accepts(event)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    if (this.dropAt() !== 'end') this.dropAt.set('end');
    this.drag.over.set(this);
  }

  /** The pointer left the list (not just moved onto one of its children). */
  dragLeave(event: DragEvent): void {
    const next = event.relatedTarget as Node | null;
    if (next && (event.currentTarget as HTMLElement).contains(next)) return;
    this.dropAt.set(null);
    if (this.drag.over() === this) this.drag.over.set(null);
  }

  drop(event: DragEvent): void {
    const at = this.dropAt();
    const dragged = this.drag.dragged();
    this.dropAt.set(null);
    if (!at || !dragged || !this.accepts(event)) return;
    event.preventDefault();
    event.stopPropagation();
    const here = this.listGroup();
    const to: RuleLocation =
      at === 'end'
        ? { group: here, index: this.rules().length }
        : at.place === 'into'
          ? { group: at.index, index: ((this.rules()[at.index] as GroupEntry).rules ?? []).length }
          : { group: here, index: at.place === 'before' ? at.index : at.index + 1 };
    this.moveRule(dragged.from, to);
    this.drag.end();
  }
}

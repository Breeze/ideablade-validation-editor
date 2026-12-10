import { Injectable, signal } from '@angular/core';

import type { Path, RuleLocation } from '../../lib/doc';

/** The rule being dragged: the rule list it's in (with that list's groups) and where in it. */
export interface DraggedRule {
  /** The `rules` array the move happens in: the global, a model's or a property's rules. */
  container: Path;
  from: RuleLocation;
}

/** The type of the drag data: a type of its own, so text fields don't take a dropped rule as text. */
export const RULE_DRAG_TYPE = 'application/x-ideablade-rule';

/**
 * The rule being dragged between the rule lists of one container (its list and the lists of its groups), which are
 * separate RuleList components. Rules move only within their container: a drop elsewhere isn't accepted.
 */
@Injectable({ providedIn: 'root' })
export class RuleDrag {
  readonly dragged = signal<DraggedRule | null>(null);
  /** The rule list the pointer is over, which shows where the rule would go: only one does, the innermost. */
  readonly over = signal<object | null>(null);

  end(): void {
    this.dragged.set(null);
    this.over.set(null);
  }
}

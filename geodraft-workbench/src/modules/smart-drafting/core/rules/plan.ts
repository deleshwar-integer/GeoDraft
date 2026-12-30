import type { Drawing, Entity } from '../drawing';
import type { Box } from '../geometry/element';
import type { Path } from '../geometry/path';

export type Properties = Record<string, unknown>;

export type Change =
  /** New geometry or properties for an existing line. Properties listed here replace the old ones, undefined removes one. */
  | { type: 'set'; id: string; path?: Path; properties?: Properties }
  | { type: 'add'; layer: string; path: Path; properties: Properties }
  | { type: 'remove'; id: string };

/** What a command wants to do. Nothing happens until the rules have passed it and it is committed as one undo step. */
export interface EditPlan {
  /** Command or strategy that made it, for example FILLET. */
  operation: string;
  /** One line for the history, for example "Fillet, radius 10.00 ft". */
  label: string;
  changes: Change[];
  params?: Properties;
  /** True when the system works out the new position. Displacement limits apply to these and not to free drafting. */
  correction?: boolean;
  /** Vertices outside this box must stay exactly as they were. */
  region?: Box;
  /** Where the correction came from, for the record. */
  source?: string;
}

export interface ChangedLine {
  before: Entity | null;
  layer: string;
  after: Path | null;
  properties: Readonly<Properties>;
}

/** Each change next to the line it starts from. Changes to lines that no longer exist are left out. */
export function changedLines(drawing: Drawing, plan: EditPlan): ChangedLine[] {
  return plan.changes.flatMap((change): ChangedLine[] => {
    if (change.type === 'add') return [{ before: null, layer: change.layer, after: change.path, properties: change.properties }];
    const before = drawing.get(change.id);
    if (!before) return [];
    if (change.type === 'remove') return [{ before, layer: before.layer, after: null, properties: before.properties }];
    return [{ before, layer: before.layer, after: change.path ?? before.path, properties: { ...before.properties, ...change.properties } }];
  });
}

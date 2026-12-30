export interface ToolAccessStore {
  /** What was chosen for each tool. A tool nobody changed is not in it. */
  chosen(): Record<string, boolean>;
  /** Save all of the changes or none of them. */
  save(changes: ReadonlyMap<string, boolean>): void;
}

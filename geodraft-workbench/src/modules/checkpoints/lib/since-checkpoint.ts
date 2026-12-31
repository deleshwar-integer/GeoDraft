import type { Checkpoint } from '../../../../shared/draft/checkpoint-api';

/** How far the drawing has moved on since its last checkpoint. Undo and redo are edits too. `checkpoints` is null until it is loaded. */
export function sinceCheckpoint(checkpoints: readonly Pick<Checkpoint, 'revision'>[] | null, revision: number): string {
  if (!checkpoints) return 'Checkpoints';
  if (!checkpoints.length) return revision ? 'No checkpoint yet' : 'Checkpoints';
  const edits = revision - Math.max(...checkpoints.map(checkpoint => checkpoint.revision));
  return edits <= 0 ? 'At checkpoint' : `${edits} ${edits === 1 ? 'edit' : 'edits'} since checkpoint`;
}

/** A name to start from, one higher than the highest number in use. */
export function nextName(checkpoints: readonly Pick<Checkpoint, 'name'>[]): string {
  return `Checkpoint ${Math.max(0, ...checkpoints.map(({ name }) => Number(/^Checkpoint (\d{1,6})$/.exec(name)?.[1] ?? 0))) + 1}`;
}

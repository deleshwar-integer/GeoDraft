import type { DraftSaving } from '../state/useDraftSaving';

/** What the engineer reads about saving: a few words, and more when they point at it. */
export function saveText(status: DraftSaving['status'], problem: string | null, kept: boolean): { text: string; about: string; warn: boolean } {
  if (status === 'conflict') return { text: 'Not saved', about: 'This drawing was changed elsewhere. The Edit step asks which version to keep.', warn: true };
  if (status === 'opening') return { text: 'Opening', about: problem ? `Your saved edits could not be loaded. ${problem} Trying again…` : 'Reading your saved edits.', warn: false };
  if (status === 'saved') return { text: 'Saved', about: 'Every edit is saved. It happens by itself while you work.', warn: false };
  if (problem) return { text: 'Not saved', warn: true, about: `${problem} ${kept ? 'Your edits are kept in this browser until they can be saved.' : 'This browser could not keep your edits either. Export the draft before you leave.'}` };
  return status === 'saving' ? { text: 'Saving', about: 'Sending your latest edits.', warn: false } : { text: 'Not saved yet', about: 'Your latest edits are saved in a moment. Click to save now.', warn: false };
}

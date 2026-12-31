import { expect, it } from 'vitest';
import { saveText } from './save-text';

it('says when edits are saved, and warns only when something is in the way', () => {
  const read = (...input: Parameters<typeof saveText>) => { const { text, warn } = saveText(...input); return [text, warn]; };
  expect(read('saved', null, true)).toEqual(['Saved', false]);
  expect(read('unsaved', null, true)).toEqual(['Not saved yet', false]);
  expect(read('saving', null, true)).toEqual(['Saving', false]);
  // Trying again after a failure must not look as if all is well.
  expect(read('saving', 'No connection.', true)).toEqual(['Not saved', true]);
  expect(read('conflict', null, true)).toEqual(['Not saved', true]);
  expect(saveText('unsaved', 'No connection.', true).about).toContain('kept in this browser');
  expect(saveText('unsaved', 'No connection.', false).about).toContain('Export the draft');
});

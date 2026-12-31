import { describe, expect, it } from 'vitest';
import { nextName, sinceCheckpoint } from './since-checkpoint';

const at = (...revisions: number[]) => revisions.map(revision => ({ revision }));

describe('sinceCheckpoint', () => {
  it('counts from the latest version, whatever the order', () => {
    expect(sinceCheckpoint(at(3, 7, 5), 19)).toBe('12 edits since checkpoint');
    expect(sinceCheckpoint(at(7), 8)).toBe('1 edit since checkpoint');
    expect(sinceCheckpoint(at(7), 7)).toBe('At checkpoint');
  });
  it('does not call a drawing without edits unprotected', () => {
    expect(sinceCheckpoint([], 0)).toBe('Checkpoints');
    expect(sinceCheckpoint([], 4)).toBe('No checkpoint yet');
    expect(sinceCheckpoint(null, 4)).toBe('Checkpoints');
  });
});

it('suggests a name that is not taken', () => {
  expect(nextName([])).toBe('Checkpoint 1');
  expect(nextName([{ name: 'Checkpoint 2' }, { name: 'Before review' }, { name: 'Checkpoint 10' }])).toBe('Checkpoint 11');
});

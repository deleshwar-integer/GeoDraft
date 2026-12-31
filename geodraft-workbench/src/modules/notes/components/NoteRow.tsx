import type { ReactNode } from 'react';
import type { Note } from '../../../../shared/notes/note-api';
import { cn } from '../../../shared/lib/cn';
import { NoteFiles } from './NoteFiles';

interface NoteRowProps {
  projectId: string;
  note: Note;
  /** What the note is about, such as the section or the drawing. */
  about: string | null;
  selected?: boolean;
  /** Buttons for this note. */
  children?: ReactNode;
}

export function NoteRow({ projectId, note: { id, text, author, createdAt, resolved, files }, about, selected, children }: NoteRowProps) {
  return <li data-note={id} aria-current={selected || undefined} className={cn('grid gap-1 rounded-md border p-1.5', selected ? 'border-brand-500 bg-surface-50' : 'border-surface-200')}>
    <p className={cn('whitespace-pre-line break-words text-xs text-surface-900', resolved && 'text-surface-500')}>{text}</p>
    {files.length > 0 && <NoteFiles projectId={projectId} files={files} />}
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className="min-w-0 flex-1 text-2xs text-surface-500">{[about, author?.name, new Date(createdAt).toLocaleString()].filter(Boolean).join(' · ')}{resolved && ` · Resolved${resolved.by ? ` by ${resolved.by}` : ''}`}</span>
      <span className="flex items-center">{children}</span>
    </div>
  </li>;
}

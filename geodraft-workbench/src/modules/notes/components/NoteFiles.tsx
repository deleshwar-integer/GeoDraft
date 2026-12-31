import { FileText, X } from 'lucide-react';
import type { ProjectFile } from '../../../../shared/notes/note-api';
import { Button } from '../../../shared/ui';
import { fileUrl } from '../api/notes-api';
import { sizeText } from '../lib/files';

/** Small pictures of the attached files. A click opens the picture, or saves the PDF file. */
export function NoteFiles({ projectId, files, onRemove }: { projectId: string; files: readonly ProjectFile[]; onRemove?(file: ProjectFile): void }) {
  return <ul className="flex flex-wrap gap-1.5">{files.map(file => {
    const { id, name, type, size } = file;
    return <li key={id} className="relative">
      <a href={fileUrl(projectId, id)} target="_blank" rel="noreferrer" aria-label={`Open ${name}, ${sizeText(size)}`} className="grid size-14 place-items-center overflow-hidden rounded-md border border-surface-200 bg-surface-50 hover:border-brand-500">
        {type.startsWith('image/') ? <img src={fileUrl(projectId, id)} alt="" loading="lazy" className="size-full object-cover" />
          : <span className="grid place-items-center gap-0.5 p-0.5 text-2xs text-surface-700"><FileText size={16} aria-hidden="true" /><span className="max-w-12 truncate">{name}</span></span>}
      </a>
      {onRemove && <Button size="xs" variant="secondary" className="absolute -right-1.5 -top-1.5 size-4 rounded-full p-0" aria-label={`Remove ${name}`} onClick={() => onRemove(file)}><X size={9} aria-hidden="true" /></Button>}
    </li>;
  })}</ul>;
}

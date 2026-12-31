import { useEffect, useState, type FormEvent } from 'react';
import { Camera, MapPin, X } from 'lucide-react';
import { NOTE_LIMITS } from '../../../../shared/notes/note-api';
import { Button, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, Field, FileInput, Notice, SelectField, Textarea } from '../../../shared/ui';
import { useSections } from '../../sections';
import { removeFile } from '../api/notes-api';
import { canCapture } from '../lib/capture';
import { ACCEPTED_FILES, fileProblem, screenshotName, sizeText } from '../lib/files';
import { useNotes, type NoteDraft } from '../state/NotesProvider';
import { NoteFiles } from './NoteFiles';

/** The files that wait to be sent, with a small picture of each image. */
export function WaitingFiles({ files, onRemove }: { files: readonly File[]; onRemove(file: File): void }) {
  const [pictures, setPictures] = useState<readonly (string | null)[]>([]);
  useEffect(() => {
    const urls = files.map(file => file.type.startsWith('image/') ? URL.createObjectURL(file) : null);
    setPictures(urls);
    return () => urls.forEach(url => { if (url) URL.revokeObjectURL(url); });
  }, [files]);
  if (!files.length) return null;
  return <ul className="grid gap-1" aria-label="Files to add">{files.map((file, i) => <li key={`${file.name} ${i}`} className="flex items-center gap-2 text-2xs text-surface-700">
    {pictures[i] && <img src={pictures[i]} alt="" className="h-10 w-14 rounded border border-surface-200 object-cover" />}
    <span className="min-w-0 flex-1 truncate">{file.name} · {sizeText(file.size)}</span>
    <Button type="button" size="xs" variant="ghost" aria-label={`Leave out ${file.name}`} onClick={() => onRemove(file)}><X size={12} aria-hidden="true" /></Button>
  </li>)}</ul>;
}

/** Pictures that were pasted. The browser calls every one of them image.png. */
export const pastedFiles = (data: DataTransfer) => [...data.files].map(file => file.name === 'image.png' ? new File([file], screenshotName(new Date()), { type: file.type }) : file);

function NoteForm({ draft }: { draft: NoteDraft }) {
  const { projectId, setDraft, save, place, capture } = useNotes(), { sections } = useSections();
  const [saving, setSaving] = useState(false), [removed, setRemoved] = useState<string[]>([]);
  const add = (files: File[]) => {
    setDraft({ problem: files.map(fileProblem).find(Boolean) ?? null, files: [...draft.files, ...files.filter(file => !fileProblem(file))] });
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    await save();
    setSaving(false);
  };
  return <Dialog open onOpenChange={open => { if (!open) setDraft(null); }}>
    <DialogContent className="max-w-md" aria-describedby={undefined} onPaste={event => {
      const files = pastedFiles(event.clipboardData);
      if (files.length) { event.preventDefault(); add(files); }
    }}>
      <DialogHeader><DialogTitle>{draft.note ? 'Change note' : 'New note'}</DialogTitle></DialogHeader>
      <form className="grid gap-3" onSubmit={event => void submit(event)}>
        {draft.problem && <Notice tone="error">{draft.problem}</Notice>}
        <Field label="Note"><Textarea autoFocus required rows={4} maxLength={NOTE_LIMITS.text} value={draft.text} onChange={event => setDraft({ text: event.target.value })} /></Field>
        {!!sections?.length && <Field label="Section"><SelectField value={draft.section ?? 'none'} onValueChange={value => setDraft({ section: value === 'none' ? null : value })}>
          <option value="none">None</option>
          {draft.section && !sections.some(section => section.id === draft.section) && <option value={draft.section}>Deleted section</option>}
          {sections.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </SelectField></Field>}
        <Field label="Place on the map" group>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" variant="secondary" onClick={() => place(true)}><MapPin size={13} aria-hidden="true" /> {draft.point ? 'Move the pin' : 'Place a pin'}</Button>
            {draft.point && <Button type="button" size="sm" variant="ghost" onClick={() => setDraft({ point: null })}>Remove the pin</Button>}
          </div>
        </Field>
        <Field label="Screenshots and files" hint="Paste a screenshot here with Ctrl+V, or choose images and PDF files of up to 20 MB." group>
          <div className="grid gap-2">
            {draft.note && <NoteFiles projectId={projectId} files={draft.note.files.filter(file => !removed.includes(file.id))}
              onRemove={file => { removeFile(projectId, file.id).then(() => setRemoved(ids => [...ids, file.id]), error => setDraft({ problem: error instanceof Error ? error.message : String(error) })); }} />}
            <WaitingFiles files={draft.files} onRemove={file => setDraft({ files: draft.files.filter(item => item !== file) })} />
            <div className="flex flex-wrap items-center gap-2">
              {canCapture() && <Button type="button" size="sm" variant="secondary" onClick={() => void capture()}><Camera size={13} aria-hidden="true" /> Screenshot of the map</Button>}
              <FileInput variant="button" size="sm" multiple accept={ACCEPTED_FILES} placeholder="Choose files" onFilesChange={add} />
            </div>
          </div>
        </Field>
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={() => setDraft(null)}>Cancel</Button>
          <Button type="submit" disabled={saving || !draft.text.trim()}>{saving ? 'Saving…' : draft.note ? 'Save' : 'Add note'}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}

/** Steps aside while the person places the pin, or a screenshot is made. What they wrote is kept meanwhile. */
export function NoteDialog() {
  const { draft, busy } = useNotes();
  return draft && !busy ? <NoteForm draft={draft} /> : null;
}

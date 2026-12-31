import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Check, ExternalLink, FolderOpen, RotateCcw, Trash2 } from 'lucide-react';
import { NOTE_LIMITS, type Note, type ProjectFile, type ProjectLink } from '../../../../shared/notes/note-api';
import { includesAccess, type ProjectSummary } from '../../../../shared/projects/project-api';
import { Button, CheckboxField, Dialog, DialogContent, DialogHeader, DialogTitle, Field, FileInput, Notice, SelectField, Spinner, Textarea, TextInput } from '../../../shared/ui';
import { useAuth } from '../../auth';
import { useProjects } from '../../projects';
import { addFile, addNote, changeLinks, changeNote, getFiles, getLinks, getNotes, removeFile } from '../api/notes-api';
import { ACCEPTED_FILES, fileProblem } from '../lib/files';
import { NoteFiles } from './NoteFiles';
import { NoteRow } from './NoteRow';
import { IconButton } from './NotesPanel';

interface Contents { notes: Note[]; files: ProjectFile[]; links: ProjectLink[] }

const WEB_PAGE = 'web';
const heading = 'text-xs font-bold uppercase tracking-wide text-surface-500';

/** Everything about a project that is not a line in a drawing. */
export function ProjectNotesDialog({ project, onClose }: { project: ProjectSummary; onClose(): void }) {
  const { id: projectId, access, archived, drawings } = project, { user } = useAuth(), { projects } = useProjects();
  const [contents, setContents] = useState<Contents | null>(null), [problem, setProblem] = useState<string | null>(null), [busy, setBusy] = useState(false), [settled, showSettled] = useState(false);
  const [text, setText] = useState(''), [target, setTarget] = useState(WEB_PAGE), [address, setAddress] = useState(''), [description, setDescription] = useState('');
  const mayAdd = !archived && includesAccess(access, 'reviewer'), mayLink = !archived && includesAccess(access, 'editor');

  const load = useCallback(async () => {
    const [notes, files, links] = await Promise.all([getNotes(projectId), getFiles(projectId), getLinks(projectId)]);
    setContents({ notes, files, links });
  }, [projectId]);
  /** Do something, and show what there is afterwards. Returns whether it worked. */
  const attempt = useCallback(async (task: () => Promise<unknown>) => {
    setBusy(true);
    let failed: string | null = null;
    try { await task(); } catch (error) { failed = error instanceof Error ? error.message : String(error); }
    await load().catch(error => { failed ??= error instanceof Error ? error.message : String(error); });
    setProblem(failed);
    setBusy(false);
    return !failed;
  }, [load]);
  useEffect(() => { void attempt(async () => {}); }, [attempt]);

  const submitNote = async (event: FormEvent) => {
    event.preventDefault();
    if (await attempt(() => addNote(projectId, { text: text.trim() }))) setText('');
  };
  const submitLink = async (event: FormEvent) => {
    event.preventDefault();
    const link = { description: description.trim() };
    if (await attempt(() => changeLinks(projectId, { add: target === WEB_PAGE ? { ...link, url: address.trim() } : { ...link, project: target } }))) { setAddress(''); setDescription(''); setTarget(WEB_PAGE); }
  };
  const addFiles = (files: File[]) => {
    const wrong = files.map(fileProblem).find(Boolean);
    if (wrong) setProblem(wrong);
    else void attempt(async () => { for (const file of files) await addFile(projectId, file); });
  };

  const about = (note: Note) => note.drawing ? drawings.find(drawing => drawing.id === note.drawing)?.name ?? 'A drawing' : null;
  const notes = contents?.notes.filter(note => settled || !note.resolved) ?? [];
  const others = projects?.filter(other => other.id !== projectId && !other.archived) ?? [];
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent className="max-w-2xl" aria-describedby={undefined}>
      <DialogHeader><DialogTitle>Notes, files and links: {project.name}</DialogTitle></DialogHeader>
      {problem && <Notice tone="error">{problem}</Notice>}
      {!contents && !problem && <Spinner label="Loading" />}
      {contents && <>
        <section className="grid gap-2" aria-label="Notes">
          <div className="flex items-center gap-3"><h3 className={heading}>Notes</h3>
            {contents.notes.some(note => note.resolved) && <CheckboxField checked={settled} onCheckedChange={showSettled}>Show resolved notes</CheckboxField>}</div>
          {!notes.length && <p className="text-xs text-surface-500">{contents.notes.length ? 'No open notes.' : 'No notes yet. To put a note on a place or a section, open the drawing.'}</p>}
          {notes.length > 0 && <ul className="grid max-h-64 gap-1 overflow-y-auto">{notes.map(note => <NoteRow key={note.id} projectId={projectId} note={note} about={about(note)}>
            {mayAdd && <IconButton icon={note.resolved ? RotateCcw : Check} label={note.resolved ? 'Open again' : 'Resolve'} about={note.text.slice(0, 40)} onClick={() => void attempt(() => changeNote(projectId, note.id, { resolved: !note.resolved }))} />}
            {mayAdd && !note.drawing && (access === 'owner' || note.author?.id === user.id) && <IconButton icon={Trash2} label="Delete" about={note.text.slice(0, 40)} onClick={() => void attempt(() => changeNote(projectId, note.id, { removed: true }))} />}
          </NoteRow>)}</ul>}
          {mayAdd && <form className="flex items-end gap-2" onSubmit={event => void submitNote(event)}>
            <Textarea aria-label="New note about the project" placeholder="A note about the whole project" rows={2} className="flex-1" maxLength={NOTE_LIMITS.text} value={text} onChange={event => setText(event.target.value)} />
            <Button type="submit" size="sm" disabled={busy || !text.trim()}>Add note</Button>
          </form>}
        </section>

        <section className="grid gap-2" aria-label="Files">
          <h3 className={heading}>Files</h3>
          {!contents.files.length && <p className="text-xs text-surface-500">No files yet.</p>}
          {contents.files.length > 0 && <ul className="grid gap-1">{contents.files.map(file => <li key={file.id} className="flex items-center gap-2">
            <NoteFiles projectId={projectId} files={[file]} />
            <span className="min-w-0 flex-1 text-xs text-surface-900"><span className="block truncate">{file.name}</span>
              <span className="text-2xs text-surface-500">{[file.author, new Date(file.createdAt).toLocaleString()].filter(Boolean).join(' · ')}</span></span>
            {mayAdd && (access === 'owner' || file.author === user.name) && <IconButton icon={Trash2} label="Remove" about={file.name} onClick={() => void attempt(() => removeFile(projectId, file.id))} />}
          </li>)}</ul>}
          {mayAdd && <FileInput variant="button" size="sm" multiple disabled={busy} className="justify-self-start" accept={ACCEPTED_FILES} placeholder="Add images or PDF files" onFilesChange={addFiles} />}
        </section>

        <section className="grid gap-2" aria-label="Links">
          <h3 className={heading}>Links</h3>
          {!contents.links.length && <p className="text-xs text-surface-500">No links yet.</p>}
          {contents.links.length > 0 && <ul className="grid gap-1">{contents.links.map(({ id, url, project: linked, description }) => <li key={id} className="flex items-center gap-2 text-xs">
            {url ? <ExternalLink size={13} className="shrink-0 text-surface-400" aria-hidden="true" /> : <FolderOpen size={13} className="shrink-0 text-surface-400" aria-hidden="true" />}
            <span className="min-w-0 flex-1 break-words text-surface-900">
              {url ? <a className="text-brand-700 underline" href={url} target="_blank" rel="noreferrer">{description || url}</a>
                : linked ? <>Project “{linked.name}”{description && `: ${description}`}</> : <>A project that is not shared with you{description && `: ${description}`}</>}
            </span>
            {mayLink && <IconButton icon={Trash2} label="Remove link" about={description || url || linked?.name || 'project'} onClick={() => void attempt(() => changeLinks(projectId, { remove: id }))} />}
          </li>)}</ul>}
          {mayLink && <form className="grid items-end gap-2 sm:grid-cols-[1fr_1fr_1fr_auto]" onSubmit={event => void submitLink(event)}>
            <Field label="Link to"><SelectField value={target} onValueChange={setTarget}>
              <option value={WEB_PAGE}>A web page</option>
              {others.map(other => <option key={other.id} value={other.id}>{other.name}</option>)}
            </SelectField></Field>
            {target === WEB_PAGE ? <Field label="Web address"><TextInput type="url" required placeholder="https://" maxLength={NOTE_LIMITS.url} value={address} onChange={event => setAddress(event.target.value)} /></Field> : <span />}
            <Field label="Description"><TextInput maxLength={NOTE_LIMITS.linkDescription} value={description} onChange={event => setDescription(event.target.value)} /></Field>
            <Button type="submit" size="sm" disabled={busy || (target === WEB_PAGE && !address.trim())}>Add link</Button>
          </form>}
        </section>
      </>}
    </DialogContent>
  </Dialog>;
}

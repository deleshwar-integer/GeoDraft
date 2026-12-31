import { useEffect, useMemo, useState } from 'react';
import { Archive, ArchiveRestore, CopyPlus, FileText, FolderOpen, Lock, Pencil, Plus, Share2, StickyNote, Users, type LucideIcon } from 'lucide-react';
import { includesAccess, type DrawingSummary, type ProjectSummary } from '../../../../shared/projects/project-api';
import { Badge, Button, Card, CheckboxField, Notice, SearchInput, Skeleton, SkeletonRegion, Spinner, Tooltip } from '../../../shared/ui';
import { archiveDrawing, archiveProject } from '../api/projects-api';
import { findProjects, recentDrawings } from '../lib/find-projects';
import { groupProjects } from '../lib/group-projects';
import { useProjects } from '../state/ProjectsProvider';
import { CopyDrawingDialog, RenameDrawingDialog } from './DrawingDialogs';
import { ProjectDialog } from './ProjectDialog';
import { ShareDialog } from './ShareDialog';

const ACCESS_TEXT = { viewer: 'You can view', reviewer: 'You can review', editor: 'You can edit', owner: 'Owner' } as const;
const editsText = (edits: number) => edits === 0 ? 'No edits' : edits === 1 ? '1 edit' : `${edits} edits`;
const accessText = ({ member, access, owners }: ProjectSummary) => member && access === 'owner' ? 'Owner'
  : `${ACCESS_TEXT[access]}${!member && access === 'owner' ? ' rights as admin' : ''} · Owner: ${owners.join(', ')}`;

type OpenDialog =
  | { kind: 'project'; project: ProjectSummary | null }
  | { kind: 'share'; id: string }
  | { kind: 'rename' | 'copy'; drawing: DrawingSummary };

function IconButton({ icon: Icon, label, about, onClick }: { icon: LucideIcon; label: string; about: string; onClick(): void }) {
  return <Tooltip content={label} side="top" size="sm">
    <Button size="xs" variant="ghost" aria-label={`${label}: ${about}`} onClick={onClick}><Icon size={13} aria-hidden="true" /></Button>
  </Tooltip>;
}

interface ProjectsPageProps {
  /** The open drawing. */
  openId: string;
  busy: boolean;
  /** Why the last drawing did not open. */
  problem: string | null;
  onOpen(id: string): void;
  /** Start an extraction that is saved in the chosen project. */
  onExtract(): void;
  /** Show the notes, files and links of a project. */
  onNotes(projectId: string): void;
}

export function ProjectsPage({ openId, busy, problem: openProblem, onOpen, onExtract, onNotes }: ProjectsPageProps) {
  const { projects, problem, reload, chooseTarget } = useProjects();
  const [query, setQuery] = useState(''), [showArchived, setShowArchived] = useState(false);
  const [dialog, setDialog] = useState<OpenDialog | null>(null), [failed, setFailed] = useState<string | null>(null);
  // What others changed, and extractions that finished, show when the page is opened or used again.
  useEffect(() => {
    const load = () => void reload();
    load();
    window.addEventListener('focus', load);
    return () => window.removeEventListener('focus', load);
  }, [reload]);
  const found = useMemo(() => findProjects(projects ?? [], query, showArchived), [projects, query, showArchived]);
  const recent = useMemo(() => query.trim() ? [] : recentDrawings(projects ?? []), [projects, query]);
  const shared = dialog?.kind === 'share' ? projects?.find(project => project.id === dialog.id) : undefined;
  const close = () => setDialog(null);

  async function attempt(task: Promise<void>) {
    try {
      await task;
      setFailed(null);
      await reload();
    } catch (error) {
      setFailed(error instanceof Error ? error.message : String(error));
    }
  }
  const openButton = ({ id, name, ready }: DrawingSummary) =>
    <Button size="xs" aria-label={`Open ${name}`} disabled={!ready || busy} onClick={() => onOpen(id)}>Open</Button>;

  const drawingRow = (project: ProjectSummary, drawing: DrawingSummary) => {
    const { id, name, ready, edits, updatedAt, archived, checkpoint, sections } = drawing, inactive = archived || project.archived;
    return <li key={id} className="flex flex-wrap items-center gap-2 rounded-md border border-surface-200 px-2.5 py-1.5">
      <FileText size={14} className="shrink-0 text-surface-400" aria-hidden="true" />
      <span className="min-w-32 flex-1 truncate text-xs font-medium text-surface-900">{name}</span>
      {id === openId && <Badge tone="outline">Open now</Badge>}
      {archived && <Badge tone="outline">Archived</Badge>}
      <span className="text-2xs text-surface-500">{ready ? `${editsText(edits)}${sections.total ? ` · ${sections.done} of ${sections.total} sections done` : ''}${checkpoint ? ` · Last checkpoint: ${checkpoint.name}, ${new Date(checkpoint.createdAt).toLocaleDateString()}` : ''} · Saved ${new Date(updatedAt).toLocaleString()}` : <><Spinner label="Extracting" /> Extracting…</>}</span>
      <span className="flex items-center gap-0.5">
        {ready && !inactive && includesAccess(project.access, 'editor') && <>
          <IconButton icon={Pencil} label="Rename" about={name} onClick={() => setDialog({ kind: 'rename', drawing })} />
          <IconButton icon={CopyPlus} label="Save as copy" about={name} onClick={() => setDialog({ kind: 'copy', drawing })} />
        </>}
        {ready && !project.archived && project.access === 'owner' && <IconButton icon={archived ? ArchiveRestore : Archive} label={archived ? 'Restore' : 'Archive'} about={name}
          onClick={() => void attempt(archiveDrawing(id, !archived))} />}
      </span>
      {!inactive && openButton(drawing)}
    </li>;
  };

  return <div className="min-h-0 flex-1 overflow-y-auto p-3 md:p-4">
    <div className="mx-auto grid max-w-5xl gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <SearchInput aria-label="Search projects and drawings" placeholder="Search projects and drawings" className="w-72" value={query} onChange={event => setQuery(event.target.value)} />
        <CheckboxField checked={showArchived} onCheckedChange={setShowArchived}>Show archived</CheckboxField>
        <Button size="sm" className="ml-auto" onClick={() => setDialog({ kind: 'project', project: null })}><Plus size={14} aria-hidden="true" /> New project</Button>
      </div>
      {problem && <Notice tone="error" action={<Button size="xs" variant="secondary" onClick={() => void reload()}>Try again</Button>}>The projects could not be loaded. {problem}</Notice>}
      {(openProblem ?? failed) && <Notice tone="error">{openProblem ?? failed}</Notice>}
      {!projects && !problem && <SkeletonRegion label="Loading the projects" className="grid gap-2"><Skeleton className="h-24 w-full" /><Skeleton className="h-24 w-full" /></SkeletonRegion>}
      {projects?.length === 0 && <Notice>You have no projects yet. Create one, or run an extraction: it is saved in “My drawings”.</Notice>}
      {!!projects?.length && !found.length && <Notice>{query.trim() ? `Nothing matches “${query.trim()}”.${showArchived ? '' : ' Archived projects and drawings are not searched.'}` : 'Every project is archived.'}</Notice>}

      {recent.length > 0 && <section className="grid gap-2" aria-label="Recent drawings">
        <h2 className="text-xs font-bold uppercase tracking-wide text-surface-500">Recent drawings</h2>
        <ul className="grid gap-1">{recent.map(({ project, drawing }) => <li key={drawing.id} className="flex items-center gap-2 rounded-md border border-surface-200 bg-surface-0 px-2.5 py-1.5">
          <FileText size={14} className="shrink-0 text-surface-400" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate text-xs font-medium text-surface-900">{drawing.name} <span className="font-normal text-surface-500">in {project.name}</span></span>
          {drawing.id === openId && <Badge tone="outline">Open now</Badge>}
          <span className="text-2xs text-surface-500">Opened {new Date(drawing.openedAt!).toLocaleString()}</span>
          {openButton(drawing)}
        </li>)}</ul>
      </section>}

      {groupProjects(found).map(({ title, items }) => <section key={title} className="grid gap-2" aria-label={title}>
        <h2 className="text-xs font-bold uppercase tracking-wide text-surface-500">{title}</h2>
        {items.map(project => {
          const about = [project.number, project.client, project.location].filter(Boolean).join(' · ');
          return <Card key={project.id} className="grid gap-2 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <FolderOpen size={16} className="text-brand-600" aria-hidden="true" />
              <h3 className="text-sm font-semibold text-surface-900">{project.name}</h3>
              <Badge tone="outline">{project.visibility === 'team' ? <><Users size={10} aria-hidden="true" /> Team</> : <><Lock size={10} aria-hidden="true" /> Private</>}</Badge>
              {project.archived && <Badge tone="outline">Archived</Badge>}
              <span className="text-2xs text-surface-500">{accessText(project)}</span>
              <div className="ml-auto flex flex-wrap gap-1.5">
                {!project.archived && includesAccess(project.access, 'editor') && <Button size="xs" variant="secondary" onClick={() => { chooseTarget(project.id); onExtract(); }}><Plus size={12} aria-hidden="true" /> New drawing</Button>}
                <Button size="xs" variant="secondary" onClick={() => onNotes(project.id)}><StickyNote size={12} aria-hidden="true" /> Notes and links</Button>
                {project.access === 'owner' && <>
                  {!project.archived && <>
                    <Button size="xs" variant="secondary" onClick={() => setDialog({ kind: 'project', project })}><Pencil size={12} aria-hidden="true" /> Details</Button>
                    <Button size="xs" variant="secondary" onClick={() => setDialog({ kind: 'share', id: project.id })}><Share2 size={12} aria-hidden="true" /> Share</Button>
                  </>}
                  {!project.personal && <Button size="xs" variant="secondary" onClick={() => void attempt(archiveProject(project.id, !project.archived))}>
                    {project.archived ? <><ArchiveRestore size={12} aria-hidden="true" /> Restore</> : <><Archive size={12} aria-hidden="true" /> Archive</>}
                  </Button>}
                </>}
              </div>
            </div>
            {about && <p className="text-xs text-surface-700">{about}</p>}
            {project.description && <p className="whitespace-pre-line text-xs text-surface-500">{project.description}</p>}
            {!project.drawings.length ? <p className="text-xs text-surface-500">No drawings yet.</p>
              : <ul className="grid gap-1">{project.drawings.map(drawing => drawingRow(project, drawing))}</ul>}
          </Card>;
        })}
      </section>)}
    </div>
    {dialog?.kind === 'project' && <ProjectDialog project={dialog.project} onClose={close} />}
    {dialog?.kind === 'rename' && <RenameDrawingDialog drawing={dialog.drawing} onClose={close} />}
    {dialog?.kind === 'copy' && <CopyDrawingDialog drawing={dialog.drawing} onClose={close} />}
    {shared && <ShareDialog project={shared} onClose={close} />}
  </div>;
}

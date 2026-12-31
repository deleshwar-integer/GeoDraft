import { useEffect, useState, type FormEvent } from 'react';
import { FileText, FolderOpen, Lock, Pencil, Plus, Share2, Users } from 'lucide-react';
import { includesAccess, type ProjectSummary } from '../../../../shared/projects/project-api';
import { Badge, Button, Card, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, Field, Notice, Skeleton, SkeletonRegion, Spinner, TextInput } from '../../../shared/ui';
import { changeProject, createProject } from '../api/projects-api';
import { groupProjects } from '../lib/group-projects';
import { useProjects } from '../state/ProjectsProvider';
import { ShareDialog } from './ShareDialog';

const ACCESS_TEXT = { viewer: 'You can view', reviewer: 'You can review', editor: 'You can edit', owner: 'Owner' } as const;

/** Create a project, or rename the given one. */
function NameDialog({ project, onClose }: { project: ProjectSummary | null; onClose(): void }) {
  const { reload } = useProjects();
  const [name, setName] = useState(project?.name ?? ''), [busy, setBusy] = useState(false), [problem, setProblem] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await (project ? changeProject(project.id, { name }) : createProject(name));
      await reload();
      onClose();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
      setBusy(false);
    }
  }
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent className="max-w-sm" aria-describedby={undefined}>
      <DialogHeader><DialogTitle>{project ? 'Rename project' : 'New project'}</DialogTitle></DialogHeader>
      <form className="grid gap-4" onSubmit={event => void submit(event)}>
        {problem && <Notice tone="error">{problem}</Notice>}
        <Field label="Project name" hint={project ? undefined : 'Only you can see it until you share it.'}>
          <TextInput autoFocus required maxLength={120} value={name} onChange={event => setName(event.target.value)} />
        </Field>
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy || !name.trim()}>{project ? 'Rename' : 'Create'}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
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
}

export function ProjectsPage({ openId, busy, problem: openProblem, onOpen, onExtract }: ProjectsPageProps) {
  const { projects, problem, reload, chooseTarget } = useProjects();
  const [naming, setNaming] = useState<{ project: ProjectSummary | null } | null>(null), [sharing, setSharing] = useState<string | null>(null);
  // What others changed, and extractions that finished, show when the page is opened or used again.
  useEffect(() => {
    const load = () => void reload();
    load();
    window.addEventListener('focus', load);
    return () => window.removeEventListener('focus', load);
  }, [reload]);
  const shared = projects?.find(project => project.id === sharing);

  return <div className="min-h-0 flex-1 overflow-y-auto p-3 md:p-4">
    <div className="mx-auto grid max-w-5xl gap-4">
      <div className="flex items-center gap-2">
        <p className="text-xs text-surface-500">Open a drawing to continue where you stopped. Edits are saved as you work.</p>
        <Button size="sm" className="ml-auto" onClick={() => setNaming({ project: null })}><Plus size={14} aria-hidden="true" /> New project</Button>
      </div>
      {problem && <Notice tone="error" action={<Button size="xs" variant="secondary" onClick={() => void reload()}>Try again</Button>}>The projects could not be loaded. {problem}</Notice>}
      {openProblem && <Notice tone="error">{openProblem}</Notice>}
      {!projects && !problem && <SkeletonRegion label="Loading the projects" className="grid gap-2"><Skeleton className="h-24 w-full" /><Skeleton className="h-24 w-full" /></SkeletonRegion>}
      {projects?.length === 0 && <Notice>You have no projects yet. Create one, or run an extraction: it is saved in “My drawings”.</Notice>}

      {groupProjects(projects ?? []).map(({ title, items }) => <section key={title} className="grid gap-2" aria-label={title}>
        <h2 className="text-xs font-bold uppercase tracking-wide text-surface-500">{title}</h2>
        {items.map(project => <Card key={project.id} className="grid gap-2 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <FolderOpen size={16} className="text-brand-600" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-surface-900">{project.name}</h3>
            <Badge tone="outline">{project.visibility === 'team' ? <><Users size={10} aria-hidden="true" /> Team</> : <><Lock size={10} aria-hidden="true" /> Private</>}</Badge>
            <span className="text-2xs text-surface-500">{project.member && project.access === 'owner' ? 'Owner' : `${ACCESS_TEXT[project.access]}${project.member ? '' : project.access === 'owner' ? ' rights as admin' : ''} · Owner: ${project.owners.join(', ')}`}</span>
            <div className="ml-auto flex gap-1.5">
              {includesAccess(project.access, 'editor') && <Button size="xs" variant="secondary" onClick={() => { chooseTarget(project.id); onExtract(); }}><Plus size={12} aria-hidden="true" /> New drawing</Button>}
              {project.access === 'owner' && <>
                <Button size="xs" variant="secondary" onClick={() => setNaming({ project })}><Pencil size={12} aria-hidden="true" /> Rename</Button>
                <Button size="xs" variant="secondary" onClick={() => setSharing(project.id)}><Share2 size={12} aria-hidden="true" /> Share</Button>
              </>}
            </div>
          </div>
          {!project.drawings.length ? <p className="text-xs text-surface-500">No drawings yet.</p> : <ul className="grid gap-1">
            {project.drawings.map(({ id, name, ready, edits, updatedAt }) => <li key={id} className="flex items-center gap-2 rounded-md border border-surface-200 px-2.5 py-1.5">
              <FileText size={14} className="shrink-0 text-surface-400" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate text-xs font-medium text-surface-900">{name}</span>
              {id === openId && <Badge tone="outline">Open</Badge>}
              <span className="text-2xs text-surface-500">{ready ? `${edits === 0 ? 'No edits' : edits === 1 ? '1 edit' : `${edits} edits`} · ${new Date(updatedAt).toLocaleString()}` : <><Spinner label="Extracting" /> Extracting…</>}</span>
              <Button size="xs" aria-label={`Open ${name}`} disabled={!ready || busy} onClick={() => onOpen(id)}>Open</Button>
            </li>)}
          </ul>}
        </Card>)}
      </section>)}
    </div>
    {naming && <NameDialog project={naming.project} onClose={() => setNaming(null)} />}
    {shared && <ShareDialog project={shared} onClose={() => setSharing(null)} />}
  </div>;
}

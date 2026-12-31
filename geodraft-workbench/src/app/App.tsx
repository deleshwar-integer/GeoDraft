import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { ClipboardList, DraftingCompass, FileDown, FolderOpen, PenLine, ScanSearch, ShieldCheck } from 'lucide-react';
import { cn } from '../shared/lib/cn';
import { includesAccess } from '../../shared/projects/project-api';
import { AdminPage } from '../modules/admin';
import { useAuth } from '../modules/auth';
import { useBoundary } from '../modules/boundary';
import { CheckpointDialogs, PreviewBanner, useCheckpoints } from '../modules/checkpoints';
import { EditingBanner, useEditor, usePreview, useSavedFirst, useSaving } from '../modules/editor';
import { isBasemap, type BasemapId } from '../modules/map';
import { NoteDialog, ProjectNotesDialog, useNotes } from '../modules/notes';
import { CopyDrawingDialog, ProjectsPage, useDrawing, useProjects } from '../modules/projects';
import { ReferenceDialog, useReferences } from '../modules/references';
import { ReportPage } from '../modules/report';
import { useRun } from '../modules/run';
import { SectionDialogs, useSections } from '../modules/sections';
import { useFileCommands, useSmartDrafting } from '../modules/smart-drafting';
import { TOOL_PANEL_COLUMNS, TOOLS_WIDTH, useToolPanelWidth, type ToolPanelKind } from './hooks/useToolPanelWidth';
import { useFileShortcuts } from './hooks/useFileShortcuts';
import { useWorkflowStep, type WorkflowStep } from './hooks/useWorkflowStep';
import { AppFooter } from './layout/AppFooter';
import { SidebarNav, type NavItem } from './layout/SidebarNav';
import { ToolPanel } from './layout/ToolPanel';
import { TopHeaderBar } from './layout/TopHeaderBar';
import { Workbench } from './layout/Workbench';

const NAV: ReadonlyArray<NavItem<WorkflowStep>> = [
  { id: 'projects', label: 'Projects', icon: FolderOpen, tone: 'cyan' },
  { id: 'extract', label: 'Extract', icon: ScanSearch, tone: 'info' },
  { id: 'edit', label: 'Edit', icon: PenLine, tone: 'brand' },
  { id: 'draft', label: 'Drafting', icon: DraftingCompass, tone: 'brand' },
  { id: 'export', label: 'Export', icon: FileDown, tone: 'success' },
  { id: 'report', label: 'Report', icon: ClipboardList, tone: 'warning' },
  { id: 'admin', label: 'Admin', icon: ShieldCheck, tone: 'accent' },
];

const HEADINGS: Record<WorkflowStep, { title: string; description: string }> = {
  projects: { title: 'Projects', description: 'Your drawings, and the ones shared with you' },
  extract: { title: 'Extract', description: 'Load the DA boundary and pull the roads inside it, or open a finished run' },
  edit: { title: 'Edit', description: 'Reshape the extracted road lines and draw new ones' },
  draft: { title: 'Drafting', description: 'Reshape and draw road lines, and round or snap them with commands' },
  export: { title: 'Export', description: 'Send the edited lines to the engine as a DXF or CAD package' },
  report: { title: 'Report', description: 'What the engine measured, flagged and validated for the open run' },
  admin: { title: 'Admin', description: 'Settings for everyone who uses this server' },
};

export function App() {
  const { user } = useAuth(), { available, projects } = useProjects(), { drawingId, view, busy, phase, message, openSavedRun } = useRun();
  const [basemap, setBasemap] = useState<BasemapId>('street');
  const [expanded, setExpanded] = useState(false);
  const { enabled: draftingEnabled } = useSmartDrafting();
  const nav = useMemo(() => NAV.filter(({ id }) => id === 'draft' ? draftingEnabled : id === 'projects' ? available : id === 'admin' ? user.role === 'admin' : true),
    [draftingEnabled, available, user.role]);
  const { step, setStep, workStep, resume } = useWorkflowStep(available ? 'projects' : 'extract', nav);
  const panelKind: ToolPanelKind = step === 'edit' || step === 'draft' ? 'tools' : 'forms';
  const { width: savedWidth, setWidth: setToolWidth } = useToolPanelWidth(panelKind);
  const toolWidth = savedWidth ?? (panelKind === 'tools' ? TOOLS_WIDTH : null);
  const { drawing: drawingBoundary } = useBoundary();
  const { state } = useEditor();
  const { draft, tool, selection, readOnly } = state;
  const { available: hasSections, drawing: drawingSection, showPanel: showSections } = useSections(), { available: hasNotes, mayAdd: mayNote, write: writeNote, busy: noteBusy, showPanel: showNotes } = useNotes(), { available: hasReferences, showPanel: showReferences } = useReferences();
  const drawingArea = drawingBoundary || !!drawingSection || noteBusy === 'placing';
  // Map clicks edit road lines only on the Edit step, and never while the DA outline or a section is being drawn, or a note is placed.
  const editorActive = step === 'edit' && !drawingArea && !readOnly;
  const draftingActive = step === 'draft' && draftingEnabled && !drawingArea && !readOnly;
  // The Drafting step has the same road editing tools.
  const editing = (editorActive || draftingActive)
    && (draft.length > 0 || tool === 'draw' || selection.lineIds.length > 0 || Object.keys(selection.vertices).length > 0);

  useEffect(() => { if (view && isBasemap(view.basemap)) setBasemap(view.basemap); }, [view]);

  const opened = useDrawing(drawingId), { status, saveNow } = useSaving(), { preview } = usePreview(), { mayMake, openDialog } = useCheckpoints(), [copying, setCopying] = useState(false), [notesOf, setNotesOf] = useState<string | null>(null);
  const notesProject = projects?.find(project => project.id === notesOf);
  // A copy is made of the drawing, so not while the screen shows an earlier version of it.
  const mayCopy = !!opened && !preview && includesAccess(opened.project.access, 'editor');
  const files = useMemo(() => available ? {
    open: () => { setStep('projects'); return true; },
    saveAs: () => { if (mayCopy) setCopying(true); return mayCopy; },
    checkpoint: () => { if (mayMake) openDialog({ kind: 'make' }); return mayMake; },
    sections: () => { if (hasSections) showSections(); return hasSections; },
    note: () => { if (hasNotes) { if (mayNote) writeNote(); else showNotes(); } return hasNotes; },
    references: () => { if (hasReferences) showReferences(); return hasReferences; },
  } : null, [available, mayCopy, mayMake, openDialog, setStep, hasSections, showSections, hasNotes, mayNote, writeNote, showNotes, hasReferences, showReferences]);
  useFileCommands(files);
  // A copy starts from what the server has.
  const waiting = useSavedFirst(copying);
  useFileShortcuts({ save: status === 'unsaved' ? saveNow : null, files });

  // Esc leaves the full map, but only after the editor has nothing left to cancel.
  useEffect(() => {
    if (!expanded || editing || drawingSection || noteBusy) return;
    const onKey = (event: KeyboardEvent) => {
      const typing = event.target instanceof HTMLElement && /^(INPUT|SELECT|TEXTAREA)$/.test(event.target.tagName);
      if (event.key === 'Escape' && !typing) setExpanded(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [expanded, editing, drawingSection, noteBusy]);

  return <div className="geodraft-shell flex h-full flex-col overflow-hidden">
    <div className="flex min-h-0 flex-1">
      <SidebarNav<WorkflowStep> items={nav} active={step} onSelect={setStep} />
      {/* max-sm:pl-12 -- below 640px the sidebar is fixed, so the page reserves the 48px rail itself. */}
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-surface-50 max-sm:pl-12">
        <TopHeaderBar {...HEADINGS[step]} onSaveAs={mayCopy ? () => setCopying(true) : null}
          onLook={() => { if (step === 'projects' || step === 'report' || step === 'admin' || step === 'extract') resume(); }} />
        <PreviewBanner />
        {!preview && (step === 'edit' || step === 'draft') && <EditingBanner />}
        {step === 'projects' && <ProjectsPage openId={drawingId} busy={busy} problem={phase === 'failed' ? message.text : null} onExtract={() => setStep('extract')} onNotes={setNotesOf}
          onOpen={id => id === drawingId ? resume() : void openSavedRun(id)} />}
        {step === 'report' && <ReportPage />}
        {step === 'admin' && <AdminPage />}
        {/* The map stays mounted behind the report and the settings (hidden, not unmounted) so its view and the edits on it survive. */}
        <div
          className={cn(
            'grid min-h-0 flex-1 max-md:overflow-y-auto',
            expanded ? 'grid-cols-1' : TOOL_PANEL_COLUMNS,
            (step === 'projects' || step === 'report' || step === 'admin') && 'hidden',
          )}
          // The width the engineer dragged the tool column to; unset it is the default of the step.
          style={toolWidth === null ? undefined : { '--tool-w': `${toolWidth}px` } as CSSProperties}
        >
          {!expanded && <ToolPanel step={step} kind={panelKind} width={toolWidth} onWidthChange={setToolWidth} />}
          <Workbench editorActive={editorActive} draftingActive={draftingActive} step={workStep} basemap={basemap} onBasemapChange={setBasemap} expanded={expanded}
            onToggleExpanded={() => setExpanded(value => !value)} />
        </div>
      </main>
    </div>
    <AppFooter />
    <CheckpointDialogs />
    <SectionDialogs />
    <NoteDialog />
    <ReferenceDialog />
    {notesProject && <ProjectNotesDialog project={notesProject} onClose={() => setNotesOf(null)} />}
    {copying && opened && <CopyDrawingDialog drawing={opened.drawing} waiting={waiting} onCopied={id => void openSavedRun(id)} onClose={() => setCopying(false)} />}
  </div>;
}

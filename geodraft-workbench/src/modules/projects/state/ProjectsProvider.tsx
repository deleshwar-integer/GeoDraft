import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { includesAccess, type DrawingSummary, type ProjectSummary } from '../../../../shared/projects/project-api';
import { useAuth } from '../../auth';
import { getProjects } from '../api/projects-api';

interface ProjectsContextValue {
  /** False without a database: there are no projects then. */
  available: boolean;
  /** Null until they are loaded. */
  projects: ProjectSummary[] | null;
  problem: string | null;
  reload(): Promise<void>;
  /** Where the next extraction goes, or null for the person's own drawings. */
  target: ProjectSummary | null;
  chooseTarget(id: string): void;
}

const ProjectsContext = createContext<ProjectsContextValue | null>(null);

export function ProjectsProvider({ children }: { children: ReactNode }) {
  const available = useAuth().login !== 'off';
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [targetId, chooseTarget] = useState('');

  const reload = useCallback(async () => {
    if (!available) return;
    try {
      setProjects(await getProjects());
      setProblem(null);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    }
  }, [available]);
  useEffect(() => { void reload(); }, [reload]);

  const value = useMemo(() => {
    const target = projects?.find(project => project.id === targetId && !project.archived && includesAccess(project.access, 'editor')) ?? null;
    return { available, projects, problem, reload, target, chooseTarget };
  }, [available, projects, problem, reload, targetId]);
  return <ProjectsContext.Provider value={value}>{children}</ProjectsContext.Provider>;
}

/** The project and the name of a drawing. Null while the list does not have it. */
export function useDrawing(id: string): { project: ProjectSummary; drawing: DrawingSummary } | null {
  const { projects } = useProjects();
  return useMemo(() => {
    for (const project of id ? projects ?? [] : []) {
      const drawing = project.drawings.find(item => item.id === id);
      if (drawing) return { project, drawing };
    }
    return null;
  }, [projects, id]);
}

export function useProjects() {
  const value = useContext(ProjectsContext);
  if (!value) throw new Error('useProjects must be used inside ProjectsProvider.');
  return value;
}

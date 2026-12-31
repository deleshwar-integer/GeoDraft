// What the browser and the server say to each other about /api/projects/:id/notes, /files and /links.
import type { LngLat } from '../../src/shared/types/geo.ts';

export interface ProjectFile {
  id: string;
  name: string;
  type: FileType;
  size: number;
  author: string | null;
  createdAt: string;
}

/** What can be attached. The server looks at the contents, not at the name. */
export const FILE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/pdf'] as const;
export type FileType = typeof FILE_TYPES[number];

export interface Note {
  id: string;
  /** Null for a note on the project as a whole. */
  drawing: string | null;
  /** A section of that drawing. It can be gone meanwhile. */
  section: string | null;
  /** Longitude and latitude. */
  point: LngLat | null;
  text: string;
  author: { id: string; name: string } | null;
  createdAt: string;
  resolved: { by: string | null; at: string } | null;
  files: ProjectFile[];
}

/** POST /api/projects/:id/notes */
export type NewNote = Pick<Note, 'text'> & Partial<Pick<Note, 'drawing' | 'section' | 'point'>>;

/** POST /api/projects/:id/notes/:note. Only what is named changes. */
export interface NoteChanges {
  text?: string;
  section?: string | null;
  point?: LngLat | null;
  resolved?: boolean;
  removed?: true;
}

export interface ProjectLink {
  id: string;
  /** A web page, or null for a link to a project. */
  url: string | null;
  /** Null for a web page, and for a project that the person asking may not open. */
  project: { id: string; name: string } | null;
  description: string;
}

/** POST /api/projects/:id/links */
export type LinkRequest = { add: { url: string; description: string } | { project: string; description: string } } | { remove: string };

export const NOTE_LIMITS = { text: 4000, notes: 2000, files: 500, fileName: 200, fileBytes: 20 * 1024 * 1024, url: 2000, linkDescription: 300, links: 200 } as const;

// What the browser and the server say to each other about projects and who is editing a drawing.
import type { Person } from '../auth/auth-api.ts';

/** What someone may do in one project. Each level includes the ones before it. */
export const ACCESS_LEVELS = ['viewer', 'reviewer', 'editor', 'owner'] as const;
export type AccessLevel = typeof ACCESS_LEVELS[number];

export const includesAccess = (access: AccessLevel, needed: AccessLevel) => ACCESS_LEVELS.indexOf(access) >= ACCESS_LEVELS.indexOf(needed);

export type Visibility = 'private' | 'team';

export interface DrawingSummary {
  id: string;
  name: string;
  /** False while the engine is still extracting. */
  ready: boolean;
  edits: number;
  updatedAt: string;
  /** Hidden from the lists, but not deleted. */
  archived: boolean;
  /** When the person asking last opened it, or null. */
  openedAt: string | null;
  /** The latest version to come back to, or null. */
  checkpoint: { name: string; createdAt: string } | null;
  sections: { total: number; done: number };
}

/** What a project is about. Only the name is required. */
export interface ProjectDetails {
  name: string;
  /** The company's own project number. */
  number: string;
  client: string;
  location: string;
  description: string;
}

/** The longest text of each. */
export const DETAIL_LIMITS: Record<keyof ProjectDetails, number> = { name: 120, number: 60, client: 120, location: 200, description: 2000 };

export interface ProjectSummary extends ProjectDetails {
  id: string;
  visibility: Visibility;
  access: AccessLevel;
  /** False when the access comes from the project being open to the team, or from being an admin. */
  member: boolean;
  /** The project that takes this person's drawings when they choose no other. */
  personal: boolean;
  owners: string[];
  archived: boolean;
  drawings: DrawingSummary[];
}

export interface ProjectMember extends Person {
  access: AccessLevel;
  active: boolean;
}

/** Where a person left a drawing. */
export interface SavedView {
  /** Longitude and latitude. */
  center: [number, number];
  zoom: number;
  basemap: string;
  /** The files of the visible layers. */
  layers: string[];
  step: string;
  sections?: SectionsView;
}

/** How a person was looking at the sections. */
export interface SectionsView {
  /** The open section, or null for the whole drawing. */
  current: string | null;
  /** Everything outside it is hidden. */
  only: boolean;
  /** Edits outside it are refused. */
  locked: boolean;
  /** Whether the outlines are on the map. */
  shown: boolean;
}

export interface OpenedDrawing {
  id: string;
  /** The extraction it is based on. Copies share it. */
  runId: string;
  /** Null when this person has not looked at it before. */
  view: SavedView | null;
}

/** Who has a drawing open for editing. The others see it read-only. */
export interface EditingState {
  /** What the person asking may do in the project. */
  access: AccessLevel;
  editor: Person | null;
  /** Whether the person asking is the editor. */
  mine: boolean;
  /** The saved drawing's revision, so that others notice when it changes. */
  revision: number;
  /** Someone who would like to edit next. */
  requestedBy: Person | null;
}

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
}

export interface ProjectSummary {
  id: string;
  name: string;
  visibility: Visibility;
  access: AccessLevel;
  /** False when the access comes from the project being open to the team, or from being an admin. */
  member: boolean;
  /** The project that takes this person's drawings when they choose no other. */
  personal: boolean;
  owners: string[];
  drawings: DrawingSummary[];
}

export interface ProjectMember extends Person {
  access: AccessLevel;
  active: boolean;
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

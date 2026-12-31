// What the browser and the server say to each other about people: /api/auth and /api/admin/people.

/** What someone may do in GeoDraft as a whole. */
export const ROLES = ['engineer', 'admin'] as const;
export type Role = typeof ROLES[number];

export interface Person {
  id: string;
  name: string;
  email: string;
}

export interface CurrentUser extends Person {
  role: Role;
}

/** GET /api/auth/session. `user` is null when nobody is signed in. */
export interface SessionReply {
  /** "development" lets anyone on this PC choose a test user. "off" means there is no database, so no people and projects either. */
  login: 'microsoft' | 'development' | 'off';
  user: CurrentUser | null;
  /** Who can be chosen, with development login only. */
  testUsers?: { email: string; name: string; role: Role }[];
}

export interface ManagedPerson extends CurrentUser {
  active: boolean;
  /** Made for development login. Cannot sign in with Microsoft. */
  test: boolean;
  lastSeenAt: string | null;
}

export interface Invitation {
  id: string;
  email: string;
  role: Role;
  invitedBy: string;
  expiresAt: string;
}

export interface PeopleReply {
  people: ManagedPerson[];
  invitations: Invitation[];
}

import type { SessionReply } from '../../../../shared/auth/auth-api';
import { requestJson, sendJson } from '../../../shared/lib/http';

export const LOGIN_URL = '/api/auth/login';
export const getSession = () => requestJson<SessionReply>('/api/auth/session');
export const signInAsTestUser = (email: string) => sendJson<void>('/api/auth/test-login', { email });
export const signOut = () => sendJson<void>('/api/auth/logout', {});

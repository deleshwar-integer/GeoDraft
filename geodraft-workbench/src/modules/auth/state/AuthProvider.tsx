import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { CurrentUser, SessionReply } from '../../../../shared/auth/auth-api';
import { SIGNED_OUT_EVENT } from '../../../shared/lib/http';
import { Button, Notice, Spinner } from '../../../shared/ui';
import { getSession, signOut } from '../api/auth-api';
import { SessionEndedDialog } from '../components/SessionEndedDialog';
import { SignInPage } from '../components/SignInPage';

interface AuthContextValue {
  user: CurrentUser;
  login: SessionReply['login'];
  signOut(): Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

/**
 * Shows the app to people who are signed in. When a session ends while the app is open, the app stays as it is behind a
 * dialog, so that no work is lost.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<SessionReply | null>(null);
  /** Who the app on screen belongs to. */
  const [user, setUser] = useState<CurrentUser | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const reply = await getSession();
      setSession(reply);
      setProblem(null);
      if (reply.user) setUser(reply.user);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    }
  }, []);

  useEffect(() => {
    void load();
    const check = () => void load();
    window.addEventListener(SIGNED_OUT_EVENT, check);
    return () => window.removeEventListener(SIGNED_OUT_EVENT, check);
  }, [load]);

  // Someone else signed in on this browser. Nothing of the person before may stay on screen.
  const changed = !!user && !!session?.user && session.user.id !== user.id;
  useEffect(() => { if (changed) window.location.reload(); }, [changed]);

  const leave = useCallback(async () => {
    await signOut();
    window.location.assign('/');
  }, []);

  const value = useMemo(() => user && session && { user, login: session.login, signOut: leave }, [user, session, leave]);
  if (value) {
    return <AuthContext.Provider value={value}>
      {children}
      {!session!.user && <SessionEndedDialog session={session!} user={value.user} onSignedIn={load} />}
    </AuthContext.Provider>;
  }
  if (problem) {
    return <div className="grid h-full place-items-center p-4">
      <Notice tone="error" className="max-w-md" action={<Button size="sm" variant="secondary" onClick={() => void load()}>Try again</Button>}>
        GeoDraft could not start. {problem}
      </Notice>
    </div>;
  }
  if (!session) return <div className="grid h-full place-items-center"><Spinner label="Opening GeoDraft" /></div>;
  return <SignInPage session={session} onSignedIn={load} />;
}

export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth must be used inside AuthProvider.');
  return value;
}

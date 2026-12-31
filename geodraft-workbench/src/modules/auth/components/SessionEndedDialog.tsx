import { useEffect } from 'react';
import type { CurrentUser, SessionReply } from '../../../../shared/auth/auth-api';
import { Button, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../../../shared/ui';
import { LOGIN_URL } from '../api/auth-api';
import { TestUserList } from './TestUserList';

/** Shown over the app when the session ended. Signing in again closes it, and work goes on. */
export function SessionEndedDialog({ session, user, onSignedIn }: { session: SessionReply; user: CurrentUser; onSignedIn(): Promise<void> }) {
  // Microsoft sign-in happens in another window. This one looks again when it is used next.
  useEffect(() => {
    const check = () => void onSignedIn();
    window.addEventListener('focus', check);
    return () => window.removeEventListener('focus', check);
  }, [onSignedIn]);

  return <Dialog open>
    <DialogContent hideClose className="max-w-sm">
      <DialogHeader>
        <DialogTitle>Sign in again</DialogTitle>
        <DialogDescription>Your session ended. Your drawing is still open, and edits that are not saved yet are kept in this browser.</DialogDescription>
      </DialogHeader>
      {session.login === 'microsoft'
        ? <Button onClick={() => window.open(LOGIN_URL, '_blank')}>Sign in as {user.name}</Button>
        : <TestUserList users={(session.testUsers ?? []).filter(item => item.email === user.email)} onSignedIn={onSignedIn} />}
    </DialogContent>
  </Dialog>;
}

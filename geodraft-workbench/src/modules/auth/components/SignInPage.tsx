import { MapPinned } from 'lucide-react';
import type { SessionReply } from '../../../../shared/auth/auth-api';
import { buttonVariants, Card, Notice } from '../../../shared/ui';
import { LOGIN_URL } from '../api/auth-api';
import { TestUserList } from './TestUserList';

/** Why the last sign-in did not work. The server puts it in the address. */
function problemFrom(search: string): string | null {
  const params = new URLSearchParams(search), account = params.get('account');
  switch (params.get('sign-in')) {
    case 'not-invited': return `${account ?? 'This account'} does not have access to GeoDraft. Ask an admin to invite this address.`;
    case 'failed': return 'The sign-in did not succeed. Please try again.';
    case 'unavailable': return 'Microsoft sign-in cannot be reached at the moment. Try again in a few minutes.';
    default: return null;
  }
}

export function SignInPage({ session, onSignedIn }: { session: SessionReply; onSignedIn(): Promise<void> }) {
  const problem = problemFrom(window.location.search);
  return <main className="grid h-full place-items-center bg-surface-50 p-4">
    <Card className="grid w-full max-w-sm gap-4 p-6">
      <div className="flex items-center gap-2.5">
        <span className="grid size-9 place-items-center rounded-md bg-brand-50 text-brand-700" aria-hidden="true"><MapPinned size={19} /></span>
        <h1 className="text-lg font-semibold text-surface-900">Sign in to GeoDraft</h1>
      </div>
      {problem && <Notice tone="error">{problem}</Notice>}
      {session.login === 'microsoft'
        ? <a className={buttonVariants()} href={LOGIN_URL}>Sign in with Microsoft</a>
        : <>
          <p className="text-xs text-surface-500">Development login. It works only on this PC. Choose who you want to be.</p>
          <TestUserList users={session.testUsers ?? []} onSignedIn={onSignedIn} />
        </>}
    </Card>
  </main>;
}

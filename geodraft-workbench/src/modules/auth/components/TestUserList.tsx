import { useState } from 'react';
import type { SessionReply } from '../../../../shared/auth/auth-api';
import { Badge, Button, Notice } from '../../../shared/ui';
import { signInAsTestUser } from '../api/auth-api';

/** Development login: choose who to be. */
export function TestUserList({ users, onSignedIn }: { users: NonNullable<SessionReply['testUsers']>; onSignedIn(): Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function choose(email: string) {
    setBusy(true);
    try {
      await signInAsTestUser(email);
      await onSignedIn();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  return <div className="grid gap-2">
    {problem && <Notice tone="error">{problem}</Notice>}
    {users.map(({ email, name, role }) => <Button key={email} variant="secondary" className="justify-between" disabled={busy} onClick={() => void choose(email)}>
      {name}<Badge tone="outline">{role === 'admin' ? 'Admin' : 'Engineer'}</Badge>
    </Button>)}
  </div>;
}

import { useEffect, useState, type FormEvent } from 'react';
import type { PeopleReply, Role } from '../../../../../shared/auth/auth-api';
import { requestJson, sendJson } from '../../../../shared/lib/http';
import { Badge, Button, ConfirmDialog, Field, Notice, SelectField, Spinner, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TextInput } from '../../../../shared/ui';
import { useAuth } from '../../../auth';

const URL = '/api/admin/people';
const roles = <><option value="engineer">Engineer</option><option value="admin">Admin</option></>;

/** Who can use GeoDraft, and who is an admin. */
export function PeopleSettings() {
  const { user, login } = useAuth();
  const [reply, setReply] = useState<PeopleReply | null>(null);
  const [busy, setBusy] = useState(false), [problem, setProblem] = useState<string | null>(null);
  const [email, setEmail] = useState(''), [role, setRole] = useState<Role>('engineer');
  const [leaving, setLeaving] = useState<{ id: string; name: string } | null>(null);

  async function attempt(task: Promise<PeopleReply>) {
    setBusy(true);
    try {
      setReply(await task);
      setProblem(null);
      return true;
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
      return false;
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => { if (login !== 'off') void attempt(requestJson(URL)); }, [login]);
  const change = (id: string, changes: { role?: Role; active?: boolean }) => attempt(sendJson(`${URL}/${id}`, changes));
  async function invite(event: FormEvent) {
    event.preventDefault();
    if (await attempt(sendJson(`${URL}/invitations`, { email, role }))) setEmail('');
  }

  if (login === 'off') return <Notice>There are no accounts, because this server runs without a database.</Notice>;
  return <div className="grid gap-4">
    {login === 'development' && <Notice tone="warn">Development login is on. People choose a test user, without a password. It works only on this PC.</Notice>}
    {problem && <Notice tone="error">{problem}</Notice>}
    <form className="flex flex-wrap items-end gap-2" onSubmit={event => void invite(event)}>
      <Field label="Invite by email" className="w-72 max-sm:w-full"><TextInput type="email" required value={email} placeholder="name@company.com" onChange={event => setEmail(event.target.value)} /></Field>
      <SelectField className="w-32" aria-label="Role of the new person" value={role} onValueChange={value => setRole(value as Role)}>{roles}</SelectField>
      <Button type="submit" disabled={busy || !email}>Invite</Button>
      <p className="basis-full text-2xs text-surface-500">GeoDraft does not send an email. Tell the person to sign in at {window.location.origin} within 14 days.</p>
    </form>
    {!reply ? !problem && <Spinner label="Loading the people" /> : <>
      {reply.invitations.length > 0 && <ul aria-label="Open invitations" className="grid gap-1.5">
        {reply.invitations.map(item => <li key={item.id} className="flex flex-wrap items-center gap-2 text-xs">
          <span className="font-semibold text-surface-900">{item.email}</span>
          <Badge tone="outline">Invited as {item.role}</Badge>
          <span className="text-surface-500">by {item.invitedBy}, until {new Date(item.expiresAt).toLocaleDateString()}</span>
          <Button size="xs" variant="secondary" disabled={busy} onClick={() => void attempt(sendJson(`${URL}/invitations/${item.id}/cancel`, {}))}>Cancel invitation</Button>
        </li>)}
      </ul>}
      <div className="overflow-x-auto"><Table>
        <TableHeader><TableRow><TableHead>Name</TableHead><TableHead>Email</TableHead><TableHead>Role</TableHead><TableHead>Last sign-in</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
        <TableBody>{reply.people.map(person => <TableRow key={person.id}>
          <TableCell className="font-semibold">{person.name} {person.test && <Badge tone="neutral">Test</Badge>}</TableCell>
          <TableCell>{person.email}</TableCell>
          <TableCell><SelectField size="sm" className="w-28" aria-label={`Role of ${person.name}`} value={person.role} disabled={busy || !person.active} onValueChange={value => void change(person.id, { role: value as Role })}>{roles}</SelectField></TableCell>
          <TableCell>{person.lastSeenAt ? new Date(person.lastSeenAt).toLocaleString() : 'Never'}</TableCell>
          <TableCell>{!person.active ? <Button size="xs" variant="secondary" aria-label={`Activate ${person.name}`} disabled={busy} onClick={() => void change(person.id, { active: true })}>Activate</Button>
            : person.id === user.id ? 'You' : <Button size="xs" variant="secondary" aria-label={`Deactivate ${person.name}`} disabled={busy} onClick={() => setLeaving(person)}>Deactivate</Button>}</TableCell>
        </TableRow>)}</TableBody>
      </Table></div>
    </>}
    <ConfirmDialog open={!!leaving} onOpenChange={open => { if (!open) setLeaving(null); }} destructive title={`Deactivate ${leaving?.name}?`}
      description="They are signed out at once and cannot sign in again. Their projects and edits stay." confirmLabel="Deactivate"
      onConfirm={() => { if (leaving) void change(leaving.id, { active: false }); }} />
  </div>;
}

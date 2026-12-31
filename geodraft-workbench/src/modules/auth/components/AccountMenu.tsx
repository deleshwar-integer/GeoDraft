import { useState } from 'react';
import { LogOut } from 'lucide-react';
import { Tooltip } from '../../../shared/ui';
import { useAuth } from '../state/AuthProvider';

/** Who is signed in, at the bottom of the menu. */
export function AccountMenu({ collapsed }: { collapsed: boolean }) {
  const { user, login, signOut } = useAuth();
  const [problem, setProblem] = useState(false);
  if (login === 'off') return null;
  return <div className="flex w-full items-center gap-2 px-1 py-1.5">
    {!collapsed && <div className="min-w-0 flex-1 leading-tight">
      <p className="truncate text-xs font-semibold text-surface-900">{user.name}</p>
      <p role="status" className="truncate text-2xs text-surface-500">{problem ? 'Could not sign out. Try again.' : user.role === 'admin' ? 'Admin' : 'Engineer'}</p>
    </div>}
    <Tooltip content={collapsed ? `Sign out ${user.name}` : 'Sign out'} side="right" size="sm">
      <button type="button" aria-label="Sign out" className="grid size-7 shrink-0 place-items-center rounded-md text-surface-500 hover:bg-surface-100 hover:text-surface-900"
        onClick={() => void signOut().catch(() => setProblem(true))}><LogOut size={14} aria-hidden="true" /></button>
    </Tooltip>
  </div>;
}

import type { LucideIcon } from 'lucide-react';
import { useEffect } from 'react';
import { cn } from '../../../../shared/lib/cn';
import { Button } from '../../../../shared/ui';
import { useSetHoveredName } from './HoveredName';

interface IconButtonProps {
  /** Its name, read out, and shown in the card's name line while the pointer is on it. */
  label: string;
  /** The key that does the same, shown after the name. */
  keys?: string;
  icon: LucideIcon;
  pressed?: boolean;
  disabled?: boolean;
  tone?: 'plain' | 'primary' | 'danger';
  className?: string;
  onClick(): void;
}

/** A button of the road editing tools: only a small icon, so that many fit in little space. */
export function IconButton({ label, keys, icon: Icon, pressed, disabled, tone = 'plain', className, onClick }: IconButtonProps) {
  const setName = useSetHoveredName(), name = keys ? `${label} (${keys})` : label;
  const show = () => setName(() => name), hide = () => setName(current => current === name ? null : current);
  // A button that disappears under the pointer, such as Delete, sends no leave event.
  useEffect(() => () => setName(current => current === name ? null : current), [name, setName]);

  // The wrapper takes the pointer, because a disabled button reports none.
  return <span className={cn('grid min-w-0', className)} onPointerEnter={show} onPointerLeave={hide} onFocus={show} onBlur={hide}>
    <Button variant={tone === 'primary' ? 'default' : 'ghost'} aria-label={label} pressed={pressed} disabled={disabled} onClick={onClick}
      className={cn('h-[22px] w-full min-w-0 rounded-sm p-0 aria-pressed:bg-brand-600 aria-pressed:text-white', tone === 'danger' && 'text-error hover:bg-error/10')}>
      <Icon size={12} aria-hidden />
    </Button>
  </span>;
}

// Ported from the portal: the CollapsibleSection card in web/src/components/employee-form/sectionShared.tsx,
// without its HR-only parts (read-only and privacy contexts). Same GlowCard surface, chevron header and 0fr/1fr body.
import { useId, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { cn } from '../../lib/cn';
import { GlowCard } from '../GlowCard';

interface SectionProps {
  title: string;
  /** One line under the title saying what the section is for. */
  description?: string;
  /** Controls at the right of the header, such as a button. */
  actions?: ReactNode;
  defaultOpen?: boolean;
  className?: string;
  children: ReactNode;
}

/**
 * A titled card whose body folds shut. The body stays mounted while shut -- a form in it keeps what was typed --
 * and `inert` takes its controls out of the tab order and the accessibility tree until it opens again.
 */
export function Section({ title, description, actions, defaultOpen = true, className, children }: SectionProps) {
  const [open, setOpen] = useState(defaultOpen);
  const bodyId = useId();
  return <GlowCard
    // GlowCard at its mildest: a faint border glow near the pointer and no interior light, as in the portal.
    glow="ultra"
    spotlight="off"
    size="none"
    radius="lg"
    className={cn('min-w-0', className)}
  >
    <div className="flex items-center gap-2 px-3 py-2.5">
      <h3 className="m-0 min-w-0 flex-1 text-label font-bold text-surface-800">
        <button
          type="button"
          onClick={() => setOpen(value => !value)}
          aria-expanded={open}
          aria-controls={bodyId}
          className="flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md border-0 bg-transparent p-0 text-left font-[inherit] text-inherit focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500"
        >
          <ChevronRight
            aria-hidden="true"
            className={cn('size-4 shrink-0 text-surface-400 transition-transform duration-300 ease-out motion-reduce:transition-none', open && 'rotate-90')}
          />
          <span className="min-w-0 flex-1">
            <span className="block">{title}</span>
            {description && <span className="mt-0.5 block text-2xs font-normal leading-snug text-surface-500">{description}</span>}
          </span>
        </button>
      </h3>
      {actions}
    </div>
    {/* The 0fr/1fr grid row animates to the body's own height without measuring it. */}
    <div
      id={bodyId}
      inert={!open}
      className={cn(
        'grid transition-[grid-template-rows,opacity] duration-300 ease-out motion-reduce:transition-none',
        open ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0',
      )}
    >
      <div className="min-h-0 overflow-hidden">
        {/* grid-cols-1: one minmax(0, 1fr) column, so long text in a control shrinks to the card instead of widening it. */}
        <div className="grid grid-cols-1 gap-3 border-t border-surface-100 p-3">{children}</div>
      </div>
    </div>
  </GlowCard>;
}

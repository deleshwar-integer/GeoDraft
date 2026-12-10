import type { ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { Button, Popover, PopoverContent, PopoverTrigger } from '../../../../shared/ui';
import { cn } from '../../../../shared/lib/cn';

interface MapCardProps {
  /** Controlled, so the toolbar can keep one card open at a time. */
  open: boolean;
  onOpenChange(open: boolean): void;
  /** Text on the button that opens the card. */
  label: string;
  icon: ReactNode;
  /** Spoken name of the button, when it needs more than `label`. */
  buttonLabel?: string;
  /** Spoken name of the card itself. */
  cardLabel: string;
  /** Sizing and layout of the card's content, for example its width. */
  className?: string;
  /** Runs once the card has closed, before focus goes back to its button; `preventDefault()` leaves focus where it is. */
  onCloseAutoFocus?(event: Event): void;
  /** Draw the card's content at the tool column's smaller density: 0.75x spacing and a step smaller type.
   *  Widths in `className` should then be in rem, because Tailwind's `w-64` shrinks with the spacing. */
  compact?: boolean;
  children: ReactNode;
}

/** A button on the map that drops a floating card; the toolbar places the buttons side by side. */
export function MapCard({ open, onOpenChange, label, icon, buttonLabel, cardLabel, className, onCloseAutoFocus, compact, children }: MapCardProps) {
  return <Popover open={open} onOpenChange={onOpenChange}>
    <PopoverTrigger asChild>
      <Button variant="secondary" size="sm" aria-label={buttonLabel}
        className="geodraft-map-toolbar h-10 rounded-xl border-edge bg-panel shadow-lg">
        {icon}
        {label}
        <ChevronDown size={14} aria-hidden="true" />
      </Button>
    </PopoverTrigger>
    <PopoverContent align="end" sideOffset={6} aria-label={cardLabel} onCloseAutoFocus={onCloseAutoFocus}
      className={cn(compact && 'tool-panel-compact', 'geodraft-map-toolbar max-h-[var(--radix-popover-content-available-height)] max-w-[calc(100vw-1.5rem)] overflow-y-auto rounded-xl border-edge bg-panel p-2 shadow-lg', className)}>
      {children}
    </PopoverContent>
  </Popover>;
}

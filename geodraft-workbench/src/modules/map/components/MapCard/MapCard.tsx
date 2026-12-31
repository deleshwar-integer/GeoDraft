import type { ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { Button, Popover, PopoverContent, PopoverTrigger } from '../../../../shared/ui';
import { cn } from '../../../../shared/lib/cn';

interface MapCardProps {
  /** Controlled, so the toolbar can keep one card open at a time. */
  open: boolean;
  onOpenChange(open: boolean): void;
  /** Text on the button that opens the card. */
  label: ReactNode;
  icon: ReactNode;
  /** Spoken name of the button, when it needs more than `label`. */
  buttonLabel?: string;
  /** Spoken name of the card itself. */
  cardLabel: string;
  /** Sizing and layout of the card's content, for example its width. Give the width in rem: `w-64` shrinks with the card's smaller spacing. */
  className?: string;
  /** Runs once the card has closed, before focus goes back to its button; `preventDefault()` leaves focus where it is. */
  onCloseAutoFocus?(event: Event): void;
  children: ReactNode;
}

/** A button on the map that drops a floating card; the toolbar places the buttons side by side. */
export function MapCard({ open, onOpenChange, label, icon, buttonLabel, cardLabel, className, onCloseAutoFocus, children }: MapCardProps) {
  return <Popover open={open} onOpenChange={onOpenChange}>
    <PopoverTrigger asChild>
      <Button variant="secondary" size="sm" aria-label={buttonLabel}
        className="geodraft-map-toolbar h-[26px] gap-1 rounded-md border-edge px-2 text-[10px] bg-panel shadow-lg">
        {icon}
        {label}
        <ChevronDown size={10} aria-hidden="true" />
      </Button>
    </PopoverTrigger>
    <PopoverContent align="end" sideOffset={6} aria-label={cardLabel} onCloseAutoFocus={onCloseAutoFocus}
      className={cn('map-card-compact geodraft-map-toolbar max-h-[var(--radix-popover-content-available-height)] max-w-[calc(100vw-1.5rem)] overflow-y-auto rounded-lg border-edge bg-panel p-2 shadow-lg', className)}>
      {children}
    </PopoverContent>
  </Popover>;
}

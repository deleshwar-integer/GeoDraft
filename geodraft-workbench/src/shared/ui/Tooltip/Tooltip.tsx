import { forwardRef, type ComponentPropsWithoutRef, type ComponentRef, type ReactElement, type ReactNode } from 'react';
import * as TooltipPrimitive from '@radix-ui/react-tooltip';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../../lib/cn';

export const TooltipProvider = TooltipPrimitive.Provider;
const TooltipRoot = TooltipPrimitive.Root;
const TooltipTrigger = TooltipPrimitive.Trigger;

// The open and close animation is the .tooltip-content rule in tokens.css.
const tooltipContentVariants = cva('tooltip-content z-[10060] rounded-md border shadow-md', {
  variants: {
    tone: {
      default: 'border-surface-200 bg-surface-0 text-surface-800',
      inverted: 'border-surface-800 bg-surface-900 text-surface-0',
    },
    size: { sm: 'px-2 py-1 text-[11px]', md: 'px-2.5 py-1.5 text-xs' },
  },
  defaultVariants: { tone: 'default', size: 'md' },
});

const TooltipContent = forwardRef<
  ComponentRef<typeof TooltipPrimitive.Content>,
  ComponentPropsWithoutRef<typeof TooltipPrimitive.Content> & VariantProps<typeof tooltipContentVariants>
>(({ className, tone, size, sideOffset = 6, ...props }, ref) => <TooltipPrimitive.Portal>
  <TooltipPrimitive.Content ref={ref} sideOffset={sideOffset} className={cn(tooltipContentVariants({ tone, size }), className)} {...props} />
</TooltipPrimitive.Portal>);
TooltipContent.displayName = 'TooltipContent';

export interface TooltipProps extends VariantProps<typeof tooltipContentVariants> {
  /** What the tooltip says. Nothing is rendered when this is empty. */
  content: ReactNode;
  children: ReactElement;
  side?: ComponentPropsWithoutRef<typeof TooltipPrimitive.Content>['side'];
  align?: ComponentPropsWithoutRef<typeof TooltipPrimitive.Content>['align'];
  sideOffset?: number;
  /** Milliseconds before it opens; 0 shows it instantly. */
  delayDuration?: number;
  maxWidth?: number | string;
  contentClassName?: string;
}

/** Wrap any element to give it a themed hover and focus tooltip. Use it instead of the title attribute.
 *  A disabled button never reports hover, so for those use Hint. */
export function Tooltip({
  content, children, side = 'top', align = 'center', sideOffset = 6, delayDuration = 0, maxWidth = 320, contentClassName, tone, size,
}: TooltipProps) {
  if (content == null || content === '' || content === false) return children;
  return <TooltipProvider delayDuration={delayDuration} skipDelayDuration={0}>
    <TooltipRoot>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side={side} align={align} sideOffset={sideOffset} tone={tone} size={size}
        className={cn('whitespace-normal break-words', contentClassName)} style={{ maxWidth }}>
        {content}
      </TooltipContent>
    </TooltipRoot>
  </TooltipProvider>;
}

/**
 * A tooltip for a button that may be disabled. The tooltip hangs on a wrapper, because a disabled button reports no hover
 * itself; Button passes pointer events through when disabled, so the wrapper still sees the pointer.
 * The wrapper is a flex box, so the button fills it whether the parent is a grid cell or a toolbar.
 */
export function Hint({ className, children, ...tooltip }: TooltipProps & { className?: string }) {
  return <Tooltip {...tooltip}><span className={cn('inline-flex [&>*]:flex-1', className)}>{children}</span></Tooltip>;
}

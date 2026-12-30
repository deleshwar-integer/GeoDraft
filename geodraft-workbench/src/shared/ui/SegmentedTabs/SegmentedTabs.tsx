// Ported from the portal: web/src/components/SegmentedTabs.tsx -- the same pill strip with the sliding
// brand-600 indicator, rebuilt on Tailwind and given real tab semantics (roles, arrow keys, ids for the panels).
// The workbench adds a second look, "underline": icon over label with a sliding line under the chosen tab.
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '../../lib/cn';

export interface SegmentedTabItem<T extends string = string> {
  value: T;
  label: string;
  /** A count shown beside the label (hidden when 0 or absent). */
  badge?: number | undefined;
  /** Drawn above the label in the "underline" look; the pill look has no room for it. */
  icon?: LucideIcon | undefined;
}

interface SegmentedTabsProps<T extends string> {
  items: ReadonlyArray<SegmentedTabItem<T>>;
  value: T;
  onChange(value: T): void;
  /** Names the tab list for assistive technology. */
  label: string;
  /** Prefix for the tab and panel ids: see segmentedTabId and segmentedPanelId. */
  id: string;
  /** "pill" is the portal's rounded strip with a sliding pill; "underline" puts each icon over its label, with a rule under the strip and a sliding line under the chosen tab. */
  variant?: 'pill' | 'underline';
  /** "md" is the page-level strip; "sm" is the same shrunk for a toolbar or a narrow side panel. */
  size?: 'sm' | 'md';
  /** Stretch the strip across its container, each tab taking an equal share. */
  fill?: boolean;
  /** Keep one row that scrolls sideways at every width, for a narrow column. Phones always do. */
  scroll?: boolean;
  className?: string;
}

const SIZES = {
  pill: {
    md: { strip: 'p-1', tab: 'px-4 py-[7px] text-[13px]', badge: 'h-[18px] min-w-[18px] text-[11px]', icon: 16, line: '' },
    sm: { strip: 'p-[3px]', tab: 'px-3.5 py-1.5 text-xs', badge: 'h-4 min-w-4 text-[10px]', icon: 14, line: '' },
  },
  underline: {
    md: { strip: '', tab: 'flex-col gap-1.5 px-3 pb-3 pt-2 text-[13px]', badge: 'h-[18px] min-w-[18px] text-[11px]', icon: 22, line: 'h-[2.5px]' },
    // sm is the compact strip: the icon sits beside the label (a stacked icon cannot get this short and stay legible).
    // Its type and icon are fixed px, so it pins the spacing unit too and stays this size inside the compact tool column.
    sm: { strip: '[--spacing:0.25rem]', tab: 'gap-1 px-1.5 py-1 text-[10.5px] leading-tight', badge: 'h-4 min-w-4 text-[10px]', icon: 12, line: 'h-0.5' },
  },
} as const;

/** The id a tab button gets: point the panel's aria-labelledby at it. */
export const segmentedTabId = (id: string, value: string) => `${id}-tab-${value}`;
/** The id the panel for a tab should carry: the tab's aria-controls points at it. */
export const segmentedPanelId = (id: string, value: string) => `${id}-panel-${value}`;

interface IndicatorRect { left: number; top: number; width: number; height: number }

export function SegmentedTabs<T extends string>({ items, value, onChange, label, id, variant = 'pill', size = 'md', fill = false, scroll = false, className }: SegmentedTabsProps<T>) {
  const s = SIZES[variant][size];
  const underline = variant === 'underline';
  const stripRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<Partial<Record<T, HTMLButtonElement | null>>>({});
  const [indicator, setIndicator] = useState<IndicatorRect | null>(null);

  useLayoutEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    function measure() {
      const tab = tabRefs.current[value];
      if (!strip || !tab) return;
      const stripRect = strip.getBoundingClientRect();
      const tabRect = tab.getBoundingClientRect();
      // The strip can scroll sideways on a phone and the pill lives in the scrolled content,
      // so the offset is measured from the content's origin, not from the visible edge.
      setIndicator({
        left: tabRect.left - stripRect.left + strip.scrollLeft,
        top: tabRect.top - stripRect.top,
        width: tabRect.width,
        height: tabRect.height,
      });
      // Phones only: bring the chosen tab into view when it sits past the edge of the scrolling strip.
      if (scroll) strip.scrollTo({ left: tab.offsetLeft - (strip.clientWidth - tab.offsetWidth) / 2 });
      else if (window.matchMedia('(max-width: 639px)').matches && strip.scrollWidth > strip.clientWidth) {
        tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    }
    measure();
    // The strip resizes with its container (a side panel that changes width, a stretched strip), not only the window.
    const observer = new ResizeObserver(measure);
    observer.observe(strip);
    return () => observer.disconnect();
  }, [value, items, variant, size, fill, scroll]);

  function onKeyDown(event: KeyboardEvent) {
    const index = items.findIndex(item => item.value === value);
    const last = items.length - 1;
    const next = event.key === 'ArrowRight' ? (index + 1) % items.length
      : event.key === 'ArrowLeft' ? (index - 1 + items.length) % items.length
      : event.key === 'Home' ? 0
      : event.key === 'End' ? last
      : -1;
    const item = items[next];
    if (!item) return;
    event.preventDefault();
    onChange(item.value);
    tabRefs.current[item.value]?.focus();
  }

  return <div
    ref={stripRef}
    role="tablist"
    aria-label={label}
    onKeyDown={onKeyDown}
    // Phones: one row that scrolls sideways (hidden scrollbar) instead of wrapping into a stack.
    className={cn(
      'relative',
      underline ? 'border-b border-surface-200' : 'gap-0.5 rounded-full bg-surface-100',
      fill ? 'flex w-full flex-nowrap' : 'inline-flex flex-wrap',
      'max-sm:flex max-sm:max-w-full max-sm:flex-nowrap max-sm:overflow-x-auto max-sm:[scrollbar-width:none] max-sm:[&::-webkit-scrollbar]:hidden',
      scroll && 'flex max-w-full flex-nowrap overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden',
      s.strip,
      className,
    )}
  >
    {indicator && <div
      aria-hidden="true"
      // Measured from the live layout, so it cannot be a static class. The underline sits on the strip's rule and only slides sideways.
      style={underline
        ? { left: indicator.left, width: indicator.width }
        : { left: indicator.left, top: indicator.top, width: indicator.width, height: indicator.height }}
      className={cn(
        'absolute transition-[left,top,width] duration-[250ms] ease-[cubic-bezier(0.4,0,0.2,1)] motion-reduce:transition-none',
        // brand-500 is held saturated in both themes (the sidebar's marker uses it too), so the line reads in light and dark.
        underline ? cn('rounded-full bg-brand-500', scroll ? 'bottom-0' : '-bottom-px', s.line) : 'rounded-full bg-brand-600',
      )}
    />}
    {items.map(item => {
      const active = item.value === value;
      const Icon = item.icon;
      return <button
        key={item.value}
        ref={element => { tabRefs.current[item.value] = element; }}
        type="button"
        role="tab"
        id={segmentedTabId(id, item.value)}
        aria-selected={active}
        aria-controls={segmentedPanelId(id, item.value)}
        tabIndex={active ? 0 : -1}
        onClick={() => onChange(item.value)}
        className={cn(
          'relative z-[1] flex cursor-pointer items-center justify-center whitespace-nowrap border-0 bg-transparent font-semibold transition-colors duration-200',
          'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand-500',
          'max-sm:shrink-0',
          underline ? 'rounded-md' : 'gap-1.5 rounded-full',
          s.tab,
          scroll && 'shrink-0 px-1',
          fill && 'min-w-0 flex-1',
          // brand-700 is the theme's strong brand text (navy in light, pale blue in dark); on the pill the label sits on brand-600, so it is white.
          underline
            ? active ? 'text-brand-700' : 'text-surface-600 hover:text-surface-900'
            : active ? 'text-white' : 'text-surface-700 hover:text-surface-900',
        )}
      >
        {underline && Icon && <Icon size={s.icon} strokeWidth={1.75} aria-hidden="true" />}
        <span className="flex items-center gap-1.5">
          {item.label}
          {!!item.badge && <span className={cn(
            'inline-flex items-center justify-center rounded-full px-[5px] font-bold transition-colors duration-200',
            s.badge,
            active && !underline ? 'bg-white/25 text-white' : 'bg-[var(--color-warning-bg)] text-[var(--color-warning-fg)]',
          )}>{item.badge}</span>}
        </span>
      </button>;
    })}
  </div>;
}

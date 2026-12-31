import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement } from 'react';
import { ChevronLeft, MapPinned, type LucideIcon } from 'lucide-react';
import { Tooltip } from '../../../shared/ui';
import { AccountMenu } from '../../../modules/auth';
import { ThemeToggle } from '../ThemeToggle';

/** The colour of a row's icon tile (`[data-tone]` in tokens.css). */
export type NavTone = 'brand' | 'info' | 'cyan' | 'warning' | 'accent' | 'success' | 'danger' | 'rose';

export interface NavItem<T extends string> {
  id: T;
  label: string;
  icon: LucideIcon;
  tone: NavTone;
}

interface SidebarNavProps<T extends string> {
  items: ReadonlyArray<NavItem<T>>;
  active: T;
  onSelect(id: T): void;
}

const STORAGE_KEY = 'geodraft_sidebar_collapsed';
/** Matches the 640px breakpoint of the phone rules in tokens.css. */
const PHONE_QUERY = '(max-width: 639px)';
const ICON_STROKE = 1.9;
/** Row geometry in px. Every offset the hover pill and active marker use comes from these, so neither needs a
 *  layout measurement. One set for every screen size: the row is 27px + 2px gap, and it must match the
 *  "Compact sizing" block in tokens.css. */
const GEOMETRY = { rowSlot: 29, rowH: 27, iconSize: 12 } as const;

const saveCollapsed = (collapsed: boolean) => {
  try { localStorage.setItem(STORAGE_KEY, collapsed ? '1' : '0'); } catch { /* private mode */ }
};

/** The portal's collapsible left navigation, with its sliding hover pill and active marker. */
export function SidebarNav<T extends string>({ items, active, onSelect }: SidebarNavProps<T>) {
  // On phones the open menu floats over the page, so with no saved choice it starts as the rail.
  const [collapsed, setCollapsed] = useState(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved !== null) return saved === '1';
    } catch { /* private mode */ }
    return window.matchMedia(PHONE_QUERY).matches;
  });
  const [hover, setHover] = useState<T | null>(null);

  const toggle = (next: boolean) => {
    setCollapsed(next);
    saveCollapsed(next);
  };

  // Ctrl/Cmd+B folds the menu, except inside a field where it means bold.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = !!target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
      if (!typing && (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'b') {
        event.preventDefault();
        setCollapsed(current => {
          saveCollapsed(!current);
          return !current;
        });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const offsets = useMemo(() => new Map(items.map((item, index) => [item.id, index * GEOMETRY.rowSlot])), [items]);
  const activeY = offsets.get(active) ?? 0;
  const hoverY = hover === null ? null : offsets.get(hover) ?? null;
  const pillOn = hoverY !== null && hover !== active;
  // The pill keeps its last position while it fades out, so it never slides back to the top.
  const lastPill = useRef(0);
  if (hoverY !== null) lastPill.current = hoverY;

  /** In the rail the label is gone, so the name moves into a tooltip that also opens on keyboard focus. */
  const withTip = (label: string, node: ReactElement) => collapsed
    ? <Tooltip content={label} side="right" align="center" sideOffset={10} contentClassName="text-[12.5px] font-semibold">{node}</Tooltip>
    : node;

  return <aside className="sidenav" data-collapsed={collapsed}>
    <div className="sidenav-brand">
      <span className="sidenav-logo" aria-hidden="true"><MapPinned size={17} strokeWidth={2} /></span>
      <span className="sidenav-label">
        <span className="sidenav-brand-name">GeoDraft</span>
        <span className="sidenav-brand-role">Workbench</span>
      </span>
    </div>

    <Tooltip content={`${collapsed ? 'Expand' : 'Collapse'} sidebar (Ctrl+B)`} side="right" size="sm">
      <button
        type="button"
        className="sidenav-handle"
        onClick={() => toggle(!collapsed)}
        aria-expanded={!collapsed}
        aria-controls="sidenav-main"
        aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
      ><ChevronLeft size={15} strokeWidth={2} /></button>
    </Tooltip>

    <nav id="sidenav-main" aria-label="Workflow" className="sidenav-list" onMouseLeave={() => setHover(null)}>
      <div
        className="sidenav-rows"
        data-pill={pillOn ? 'on' : 'off'}
        data-mark="on"
        // Offsets come from the fixed row heights above, so they cannot be static utility classes.
        style={{
          '--sn-pill-y': `${lastPill.current}px`,
          '--sn-pill-h': `${GEOMETRY.rowH}px`,
          '--sn-mark-y': `${activeY}px`,
          '--sn-mark-h': `${GEOMETRY.rowH}px`,
        } as CSSProperties}
      >
        <span className="sidenav-pill" aria-hidden="true" />
        <span className="sidenav-marker" aria-hidden="true" />
        {items.map(({ id, label, icon: Icon, tone }) => <div key={id}>
          {withTip(label, <button
            type="button"
            className="sidenav-row"
            data-active={id === active}
            aria-current={id === active ? 'page' : undefined}
            onClick={() => onSelect(id)}
            onMouseEnter={() => setHover(id)}
            onFocus={() => setHover(id)}
            onBlur={() => setHover(null)}
          >
            <span className="sidenav-icon" data-tone={tone}><Icon size={GEOMETRY.iconSize} strokeWidth={ICON_STROKE} /></span>
            <span className="sidenav-label">{label}</span>
          </button>)}
        </div>)}
      </div>
    </nav>

    <div className="sidenav-footer">
      {/* Keyed so the swapped layout cross-fades instead of snapping. */}
      <div className="sidenav-footer-body" key={collapsed ? 'rail' : 'wide'}>
        <AccountMenu collapsed={collapsed} />
        {!collapsed && <ThemeToggle />}
      </div>
    </div>
  </aside>;
}

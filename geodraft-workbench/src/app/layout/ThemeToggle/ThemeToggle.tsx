import { Monitor, Moon, Sun } from 'lucide-react';
import { Tooltip } from '../../../shared/ui';
import { useTheme, type ThemeChoice } from '../../theme';

const OPTIONS: ReadonlyArray<{ value: ThemeChoice; label: string; icon: typeof Sun }> = [
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
  { value: 'system', label: 'System', icon: Monitor },
];

/** A three-way segmented control, so "follow the OS" stays a real choice. One thumb slides between the columns (.sidenav-seg). */
export function ThemeToggle() {
  const { theme, setTheme } = useTheme();
  const index = Math.max(0, OPTIONS.findIndex(option => option.value === theme));
  return <div role="radiogroup" aria-label="Theme" className="sidenav-seg" data-index={index}>
    <span className="sidenav-seg__thumb" aria-hidden="true" />
    {OPTIONS.map(({ value, label, icon: Icon }) => <Tooltip key={value} content={label} size="sm">
      <button
        type="button"
        role="radio"
        aria-checked={theme === value}
        aria-label={label}
        onClick={() => setTheme(value)}
        className="sidenav-seg__btn"
      ><Icon size={14} strokeWidth={1.8} /></button>
    </Tooltip>)}
  </div>;
}

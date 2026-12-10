import { Kbd, SectionLabel } from '../../../../shared/ui';

const SHORTCUTS: ReadonlyArray<[keys: string[], action: string]> = [
  [['Shift', 'click'], 'Add or remove a point or line'],
  [['Shift', 'drag'], 'Box-select points'],
  [['Click last point'], 'Finish and exit drawing'],
  [['Right-click'], 'Remove the last drawing point, or delete a selected vertex'],
  [['Delete'], 'Delete the selection'],
  [['Enter'], 'Finish the line being drawn'],
  [['Esc'], 'Cancel drawing or clear the selection'],
  [['Ctrl', 'Z'], 'Undo'],
  [['Ctrl', 'Y'], 'Redo'],
];

export function ShortcutHelp() {
  return <details className="group rounded-lg border border-edge bg-field">
    <summary className="cursor-pointer select-none px-3 py-2"><SectionLabel>Shortcuts</SectionLabel></summary>
    <dl className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1.5 px-3 pb-3 text-sm">
      {SHORTCUTS.map(([keys, action]) => <div key={action} className="contents">
        <dt className="flex gap-1">{keys.map(key => <Kbd key={key}>{key}</Kbd>)}</dt>
        <dd className="text-muted">{action}</dd>
      </div>)}
    </dl>
  </details>;
}

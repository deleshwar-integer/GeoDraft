import { useState } from 'react';
import {
  Badge, Button, CheckboxField, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, Kbd, Notice, SectionLabel, SelectField, Tabs, TextInput,
} from '../../../shared/ui';
import { COMMANDS } from '../core/commands/registry';
import { RULES, ruleMode, type RuleId, type RuleMode, type RuleSettings } from '../core/rules/check';
import { SNAP_MODES, type SnapMode } from '../core/snap/snap';
import { keyName, keyProblem, MODIFIERS, SHORTCUTS, UNAVAILABLE, type ShortcutAction } from '../lib/shortcuts';
import { useSession, useWorkspace } from '../state/SmartDraftingProvider';
import { LengthField, NumberField } from './fields';

type Tab = 'snaps' | 'rules' | 'limits' | 'aliases' | 'shortcuts' | 'commands';
const TABS: readonly { id: Tab; label: string }[] = [
  { id: 'snaps', label: 'Snaps' }, { id: 'rules', label: 'Rules' }, { id: 'limits', label: 'Checks' }, { id: 'aliases', label: 'Aliases' },
  { id: 'shortcuts', label: 'Shortcuts' }, { id: 'commands', label: 'Commands' },
];

function SnapSettings() {
  const { workspace } = useWorkspace();
  useSession();
  const { settings } = workspace.session, unit = workspace.unit(), set = (changes: Partial<typeof settings>) => workspace.configure(changes);
  return <div className="grid gap-3">
    <div className="grid grid-cols-2 gap-x-4 sm:grid-cols-3">
      {(Object.entries(SNAP_MODES) as [SnapMode, { name: string }][]).map(([mode, { name }]) => <CheckboxField key={mode} checked={settings.modes.includes(mode)}
        onCheckedChange={on => set({ modes: on ? [...settings.modes, mode] : settings.modes.filter(item => item !== mode) })}>{name} <span className="text-surface-400">{mode}</span></CheckboxField>)}
    </div>
    <NumberField label="Snap distance on the screen" value={settings.aperturePx} min={2} max={50} digits={0} suffix="px" onChange={aperturePx => set({ aperturePx })} />
    <LengthField label="Longest correction on the ground (VSNAP)" metres={settings.snapCorrectionM} min={0.003} max={10} unit={unit} onChange={snapCorrectionM => set({ snapCorrectionM })} />
    <p className="text-2xs text-surface-500">The screen distance only decides what the cursor finds. How far a vertex may move on the ground is the second value, and the zoom does not change it.</p>
    <NumberField label="Polar step" value={settings.polarStepDeg} min={1} max={90} digits={1} suffix="°" onChange={polarStepDeg => set({ polarStepDeg })} />
    <LengthField label="Grid spacing" metres={settings.gridSpacingM} min={0.03} max={1000} unit={unit} onChange={gridSpacingM => set({ gridSpacingM })} />
    <CheckboxField checked={settings.crossLayer} onCheckedChange={crossLayer => set({ crossLayer })}>Snap to lines on every visible layer</CheckboxField>
    <CheckboxField checked={settings.pickAdd} onCheckedChange={pickAdd => set({ pickAdd })}>A click adds to the selection (off: a click replaces it and Shift adds)</CheckboxField>
    <CheckboxField checked={settings.confirmEdits} onCheckedChange={confirmEdits => set({ confirmEdits })}>Ask before a calculated change is applied</CheckboxField>
  </div>;
}

function RuleSettingsTab() {
  const { workspace } = useWorkspace();
  useSession();
  const { rules } = workspace.session.settings, unit = workspace.unit(), set = (changes: Partial<RuleSettings>) => workspace.configure({ rules: { ...rules, ...changes } });
  return <div className="grid gap-3">
    <p className="text-xs text-surface-500">“Block” refuses the edit. “Warn” allows it and says so. Every edit and every suggestion goes through these rules.</p>
    {(Object.entries(RULES) as [RuleId, (typeof RULES)[RuleId]][]).map(([id, rule]) => <div key={id} className="grid grid-cols-[minmax(0,1fr)_7rem] items-center gap-2 text-xs">
      <span>{rule.name}</span>
      {rule.fixed ? <span className="text-surface-500">Always blocks</span>
        : <SelectField size="sm" aria-label={rule.name} value={ruleMode(id, rules)} onValueChange={mode => set({ modes: { ...rules.modes, [id]: mode as RuleMode } })}>
          <option value="block">Block</option><option value="warn">Warn</option><option value="off">Off</option>
        </SelectField>}
    </div>)}
    <LengthField label="A verified width may differ by" metres={rules.widthToleranceM} min={0.001} max={1} unit={unit} onChange={widthToleranceM => set({ widthToleranceM })} />
    <LengthField label="Largest calculated correction" metres={rules.maxDisplacementM} min={0.01} max={10} unit={unit} onChange={maxDisplacementM => set({ maxDisplacementM })} />
    <LengthField label="Shortest segment" metres={rules.minSegmentM} min={0.001} max={5} unit={unit} onChange={minSegmentM => set({ minSegmentM })} />
    <LengthField label="Smallest arc radius" metres={rules.minRadiusM} min={0.01} max={50} unit={unit} onChange={minRadiusM => set({ minRadiusM })} />
  </div>;
}

const LIMIT_NAMES: Record<string, string> = {
  endpoint_gap_m: 'Gap that counts as a disconnected end', overshoot_m: 'Longest overshoot or undershoot', duplicate_m: 'Closer than this, vertices are duplicates', outlier_m: 'Vertex out of place by',
  redundant_tolerance_m: 'Vertex is unnecessary within', curve_gap_m: 'Chord may miss its curve by', width_tolerance_m: 'Width may differ by', placement_tolerance_m: 'Position may differ by',
  max_displacement_m: 'Largest suggested move', corner_angle_deg: 'Sharp corner from', tangent_break_deg: 'Curve break from', influence_m: 'Influence distance',
};

function LimitSettings() {
  const { workspace, run, preferences } = useWorkspace(), unit = workspace.unit(), changed = Object.keys(preferences.limits).length > 0;
  if (!run) return <p className="text-xs text-surface-500">Open a run first. The engine sends these limits with it.</p>;
  const set = (name: string, value: number) => workspace.prefer({ limits: { ...preferences.limits, [name]: value } });
  return <div className="grid gap-3">
    <p className="text-xs text-surface-500">These limits decide what the checks report. They apply to this browser only.</p>
    {Object.entries(run.limits).map(([name, [min, max]]) => {
      const value = preferences.limits[name] ?? run.settings[name], label = LIMIT_NAMES[name] ?? name;
      return name.endsWith('_deg') ? <NumberField key={name} label={label} value={value} min={min} max={max} digits={1} suffix="°" onChange={next => set(name, next)} />
        : <LengthField key={name} label={label} metres={value} min={min} max={max} unit={unit} digits={4} onChange={next => set(name, next)} />;
    })}
    <Button size="sm" variant="secondary" disabled={!changed} onClick={() => workspace.prefer({ limits: {} })}>Back to the engine's limits</Button>
  </div>;
}

function AliasSettings() {
  const { workspace, preferences } = useWorkspace(), [alias, setAlias] = useState(''), [command, setCommand] = useState(() => COMMANDS.find(item => workspace.allows(item.name))!.name), { aliases } = preferences;
  const add = () => { workspace.prefer({ aliases: { ...aliases, [alias.trim().toUpperCase()]: command } }); setAlias(''); };
  const remove = (name: string) => workspace.prefer({ aliases: Object.fromEntries(Object.entries(aliases).filter(([other]) => other !== name)) });
  return <div className="grid gap-3">
    <p className="text-xs text-surface-500">An alias may take over a built-in one, but never the name of a command. Capital and small letters are the same.</p>
    <div className="flex gap-2">
      <TextInput className="h-8 w-28 text-xs uppercase" value={alias} aria-label="New alias" placeholder="Alias" maxLength={12} onChange={event => setAlias(event.target.value)} />
      <SelectField size="sm" className="flex-1" aria-label="Command" value={command} onValueChange={setCommand}>{COMMANDS.filter(item => workspace.allows(item.name)).map(item => <option key={item.name} value={item.name}>{item.name}</option>)}</SelectField>
      <Button size="sm" disabled={!alias.trim()} onClick={add}>Add</Button>
    </div>
    {workspace.registry.conflicts.map(text => <Notice key={text} tone="warn">{text}</Notice>)}
    {Object.entries(aliases).map(([name, target]) => <div key={name} className="flex items-center gap-2 text-xs">
      <Kbd>{name}</Kbd><span className="flex-1">{target}</span><Button size="xs" variant="secondary" onClick={() => remove(name)}>Remove</Button>
    </div>)}
  </div>;
}

function ShortcutSettings() {
  const { workspace, preferences } = useWorkspace(), [problem, setProblem] = useState<string | null>(null), { keys } = preferences;
  const change = (action: ShortcutAction, key: string) => {
    const wrong = key ? keyProblem(key, action, keys) : null;
    setProblem(wrong);
    if (!wrong) workspace.prefer({ keys: { ...keys, [action]: key } });
  };
  return <div className="grid gap-3">
    <p className="text-xs text-surface-500">To change a second key, click its field and press the new key. Backspace clears it.</p>
    {problem && <Notice tone="warn">{problem}</Notice>}
    <table className="w-full text-xs">
      <thead className="text-left text-surface-500"><tr>{['Action', 'Key', 'Second key', 'In the browser'].map(name => <th key={name} className="py-1 font-medium">{name}</th>)}</tr></thead>
      <tbody>{SHORTCUTS.map(({ action, name, key, alternate, support, note }) => <tr key={action} className="border-t border-surface-100">
        <td className="py-1">{name}</td><td><Kbd>{key}</Kbd></td>
        <td><TextInput readOnly className="h-7 w-32 text-xs" aria-label={`Second key for ${name.toLowerCase()}`} value={keys[action] ?? alternate} placeholder="None"
          onKeyDown={event => {
            if (event.key === 'Tab' || event.key === 'Escape') return;
            event.preventDefault();
            if (!MODIFIERS.includes(event.key)) change(action, event.key === 'Backspace' ? '' : keyName(event.nativeEvent));
          }} /></td>
        <td><Badge tone={support === 'works' ? 'success' : 'warning'}>{support === 'works' ? 'Works' : 'Shared'}</Badge>{note && <span className="block text-2xs text-surface-500">{note}</span>}</td>
      </tr>)}</tbody>
    </table>
    <SectionLabel>Not available</SectionLabel>
    {UNAVAILABLE.map(({ key, reason }) => <p key={key} className="text-xs"><strong>{key}</strong> <span className="text-surface-500">{reason}</span></p>)}
    <SectionLabel>Mouse</SectionLabel>
    <p className="text-xs text-surface-600">
      Wheel: zoom. While no command runs, the road editing tools have the mouse, as on the Edit step: click to select, drag to pan. While a command runs: click to pick, drag left to right to select what is inside, right to left also what it touches, middle button to pan, right button to confirm, Shift and right button for the snap menu.
    </p>
  </div>;
}

function CommandReference() {
  const { workspace } = useWorkspace();
  return <table className="w-full text-xs">
    <thead className="text-left text-surface-500"><tr>{['Command', 'Alias', 'What it does', 'It asks for'].map(name => <th key={name} className="py-1 font-medium">{name}</th>)}</tr></thead>
    <tbody>{COMMANDS.filter(item => workspace.allows(item.name)).map(item => <tr key={item.name} className="border-t border-surface-100 align-top">
      <td className="py-1 pr-2 font-mono font-semibold">{item.name}</td><td className="pr-2 font-mono">{workspace.registry.aliasesOf(item).join(', ')}</td>
      <td className="pr-2">{item.summary}</td><td className="text-surface-500">{item.inputs}</td>
    </tr>)}</tbody>
  </table>;
}

const PANELS: Record<Tab, () => React.ReactNode> = {
  snaps: SnapSettings, rules: RuleSettingsTab, limits: LimitSettings, aliases: AliasSettings, shortcuts: ShortcutSettings, commands: CommandReference,
};

/** Everything an engineer can set. It is kept in this browser. */
export function SettingsDialog({ open, onOpenChange }: { open: boolean; onOpenChange(open: boolean): void }) {
  const [tab, setTab] = useState<Tab>('snaps'), Shown = PANELS[tab];
  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent className="max-w-2xl">
      <DialogHeader>
        <DialogTitle>Drafting settings</DialogTitle>
        <DialogDescription>
          Kept in this browser. On the command line, type 10,5 for X,Y, @10,5 for an offset, @25&lt;90 for distance and angle, or LL 42.43,-87.90 for latitude and longitude.
        </DialogDescription>
      </DialogHeader>
      <Tabs label="Drafting settings" tabs={TABS} value={tab} onChange={value => setTab(value as Tab)} />
      <div className="min-h-64"><Shown /></div>
    </DialogContent>
  </Dialog>;
}

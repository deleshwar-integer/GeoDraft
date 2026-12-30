import { DEFAULT_MEMORY, type CommandMemory } from '../core/commands/prompt';
import { DEFAULT_RULES, RULES, type RuleSettings } from '../core/rules/check';
import { DEFAULT_SETTINGS, type DraftingSettings } from '../core/session';
import { SNAP_MODES } from '../core/snap/snap';
import type { AlternateKeys } from './shortcuts';

export type Mode = 'manual' | 'assist' | 'batch' | 'automatic';

/** What one engineer set up. It is kept in this browser and never changes the drawing or the engine's rules. */
export interface Preferences {
  mode: Mode;
  settings: DraftingSettings;
  memory: CommandMemory;
  aliases: Record<string, string>;
  keys: AlternateKeys;
  commandLine: boolean;
  history: boolean;
  compare: boolean;
  /** Layers that cannot be edited until they are unlocked. */
  locked: string[];
  /** Conditions that Controlled Automatic may correct. Empty until the engineer chooses them. */
  automatic: string[];
  /** Analysis limits that differ from the engine's own. */
  limits: Record<string, number>;
}

export const DEFAULT_PREFERENCES: Preferences = {
  mode: 'assist', settings: DEFAULT_SETTINGS, memory: DEFAULT_MEMORY, aliases: {}, keys: {}, commandLine: true, history: false, compare: false,
  locked: ['boundary'], automatic: [], limits: {},
};

const STORAGE_KEY = 'geodraft_smart_drafting';
type Fields = Record<string, unknown>;
const isFields = (value: unknown): value is Fields => !!value && typeof value === 'object' && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === 'string';

/** Keep the saved values that still have the right type. Anything else falls back, so an old or damaged entry cannot break the workbench. */
function merge<T extends object>(defaults: T, saved: unknown): T {
  if (!isFields(saved)) return defaults;
  return Object.fromEntries(Object.entries(defaults).map(([key, value]) => {
    const next = saved[key];
    const fits = value === null ? next === null || typeof next === 'number' : typeof next === typeof value && Array.isArray(next) === Array.isArray(value)
      && next !== null && (typeof next !== 'number' || Number.isFinite(next));
    return [key, fits ? next : value];
  })) as T;
}

const record = <T>(saved: unknown, accept: (value: unknown, key: string) => value is T): Record<string, T> =>
  isFields(saved) ? Object.fromEntries(Object.entries(saved).filter((entry): entry is [string, T] => accept(entry[1], entry[0]))) : {};

export function readPreferences(saved: unknown): Preferences {
  const base = merge(DEFAULT_PREFERENCES, saved), raw = isFields(saved) ? saved : {}, settings = merge(DEFAULT_SETTINGS, raw.settings);
  const rules = isFields(raw.settings) ? raw.settings.rules : undefined;
  const modes = record(isFields(rules) ? rules.modes : undefined, (value, key): value is 'block' | 'warn' | 'off' => key in RULES && ['block', 'warn', 'off'].includes(value as string));
  return {
    ...base,
    // Controlled Automatic has to be switched on again every time.
    mode: ['manual', 'assist', 'batch'].includes(base.mode) ? base.mode : 'assist',
    settings: {
      ...settings,
      modes: settings.modes.filter(mode => mode in SNAP_MODES), selectable: settings.selectable.filter(isText),
      rules: { ...merge<RuleSettings>(DEFAULT_RULES, rules), modes },
    },
    memory: merge(DEFAULT_MEMORY, raw.memory),
    aliases: record(raw.aliases, isText), keys: record(raw.keys, isText), limits: record(raw.limits, (value): value is number => Number.isFinite(value)),
    locked: base.locked.filter(isText), automatic: base.automatic.filter(isText),
  };
}

export function loadPreferences(): Preferences {
  try {
    return readPreferences(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null'));
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

export function savePreferences(preferences: Preferences) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences)); } catch { /* private mode */ }
}

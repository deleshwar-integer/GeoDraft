import { addVertex, curveFit, deform, deleteVertex, lockVertex, pairShift, segmentArc, snapVertices } from './correct';
import { chamfer, fillet } from './corners';
import { breakLine, extend, join, offset, polylineEdit, trim } from './cut';
import { alignedDimension, analyze, area, checkpoint, distance, identify, layers, note, open, redo, references, regenerate, save, saveAs, section, undo, zoom } from './inquire';
import { align, copy, erase, mirrorCommand, move, rotateCommand, scaleCommand, stretch } from './modify';
import type { CommandContext, Run } from './prompt';

export type CommandGroup = 'Modify' | 'Vertices' | 'Correct' | 'Measure' | 'View';

export interface CommandDefinition {
  name: string;
  aliases: readonly string[];
  group: CommandGroup;
  summary: string;
  /** What the command asks for, in order. */
  inputs: string;
  /** Every state the command can wait in. The tests check that a command never shows a state that is not listed. */
  states: readonly string[];
  /** Shows the result on the map before it is confirmed. */
  preview: boolean;
  /** How an edit is undone, or null when the command changes nothing. */
  undo: string | null;
  /** Keys that start it, apart from typing its name. */
  keys?: string;
  /** Can run while another command is waiting, as ZOOM can. */
  transparent?: boolean;
  run(ctx: CommandContext): Run;
}

const ONE_STEP = 'One undo step';
const EACH = 'One undo step per result';
const SELECT = 'select-objects';

const define = (name: string, aliases: string[], group: CommandGroup, run: CommandDefinition['run'], summary: string, inputs: string, states: string[],
  extra: Partial<CommandDefinition> = {}): CommandDefinition => ({ name, aliases, group, run, summary, inputs, states, preview: true, undo: ONE_STEP, ...extra });
const inquiry = { undo: null } as const, instant = { undo: null, preview: false } as const;

export const COMMANDS: readonly CommandDefinition[] = [
  define('MOVE', ['M'], 'Modify', move, 'Move lines', 'Objects, base point, second point', [SELECT, 'base-point', 'second-point']),
  define('COPY', ['CO', 'CP'], 'Modify', copy, 'Copy lines', 'Objects, base point, points', [SELECT, 'base-point', 'copy-point'], { undo: EACH }),
  define('ROTATE', ['RO'], 'Modify', rotateCommand, 'Turn lines about a point', 'Objects, base point, angle', [SELECT, 'base-point', 'value', 'new-value', 'reference', 'reference-second']),
  define('SCALE', ['SC'], 'Modify', scaleCommand, 'Resize lines about a point', 'Objects, base point, factor', [SELECT, 'base-point', 'value', 'new-value', 'reference', 'reference-second']),
  define('MIRROR', ['MI'], 'Modify', mirrorCommand, 'Mirror lines', 'Objects, two points of the mirror line', [SELECT, 'line-first', 'line-second', 'erase-source']),
  define('ALIGN', ['AL'], 'Modify', align, 'Move and turn lines onto one or two given points', 'Objects, source and destination points', [SELECT, 'first-source', 'first-destination', 'second-source', 'second-destination', 'scale', 'confirm']),
  define('STRETCH', ['S'], 'Modify', stretch, 'Move the vertices inside a window', 'Window, base point, second point', ['select-crossing', 'base-point', 'second-point']),
  define('OFFSET', ['O'], 'Modify', offset, 'Draw a parallel line at a distance', 'Distance, object, side', ['distance', 'distance-second', 'layer', 'object', 'side'], { undo: EACH }),
  define('TRIM', ['TR'], 'Modify', trim, 'Cut lines back to other lines', 'Objects', ['pick', SELECT], { undo: EACH }),
  define('EXTEND', ['EX'], 'Modify', extend, 'Lengthen lines to meet other lines', 'Objects', ['pick', SELECT], { undo: EACH }),
  define('FILLET', ['F'], 'Modify', fillet, 'Round a corner with a tangent arc', 'Radius, first object, second object', ['first-object', 'second-object', 'radius', 'trim-mode', 'polyline', 'confirm']),
  define('CHAMFER', ['CHA'], 'Modify', chamfer, 'Cut a corner off straight', 'Distances, first object, second object', ['first-object', 'second-object', 'distance-1', 'distance-2', 'trim-mode', 'polyline', 'confirm']),
  define('JOIN', ['J'], 'Modify', join, 'Join lines end to end', 'Objects, largest gap', [SELECT, 'gap', 'confirm']),
  define('BREAK', ['BR'], 'Modify', breakLine, 'Split a line or remove part of it', 'Object, second point', ['object', 'first-point', 'second-point']),
  define('PEDIT', ['PE'], 'Modify', polylineEdit, 'Close, join, simplify or densify a polyline', 'Object, option', ['object', 'option', SELECT, 'gap', 'simplify-tolerance', 'densify-tolerance', 'confirm'], { undo: EACH }),
  define('ERASE', ['E'], 'Modify', erase, 'Remove lines', 'Objects', [SELECT], { keys: 'Delete' }),

  define('ADDVERTEX', ['AV'], 'Vertices', addVertex, 'Add a vertex on a line', 'Places on lines', ['place'], { undo: EACH }),
  define('DELVERTEX', ['DV'], 'Vertices', deleteVertex, 'Delete vertices', 'Vertices', ['vertex'], { undo: EACH, keys: 'Delete with vertices selected' }),
  define('LOCKVERTEX', ['LV'], 'Vertices', lockVertex, 'Lock or unlock vertices', 'Vertices', ['vertex'], { undo: EACH }),
  define('SEGARC', ['SA'], 'Vertices', segmentArc, 'Bend a straight segment into an arc, or back', 'Segment, point on the arc', ['segment', 'through']),

  define('VSNAP', ['VS'], 'Correct', snapVertices, 'Snap vertices to the nearest vertex, edge or reference within a set distance', 'Vertices, target', ['select-vertices', 'target-kind', 'confirm']),
  define('DEFORM', ['DF'], 'Correct', deform, 'Move a vertex and ease its neighbours along', 'Vertex, new position', ['vertex', 'new-position', 'influence', 'falloff', 'count', 'anchor', 'confirm']),
  define('PAIRSHIFT', ['PS'], 'Correct', pairShift, 'Move both road edges and the centreline together, keeping the width', 'Road, distance or two points', ['road', 'from-point', 'to-point', 'range-start', 'range-end', 'taper', 'confirm']),
  define('CURVEFIT', ['CF'], 'Correct', curveFit, 'Fit arcs to the vertices of a curve', 'First and last vertex', ['first-vertex', 'last-vertex', 'tolerance', 'confirm']),
  define('ANALYZE', ['AN'], 'Correct', analyze, 'Find geometry problems and suggest corrections', 'Nothing. Uses the selection or the visible area', [], { ...instant }),

  define('DIST', ['DI'], 'Measure', distance, 'Measure distance and angle', 'Two points, or several', ['first-point', 'next-point'], inquiry),
  define('AREA', ['AA'], 'Measure', area, 'Measure an area and its perimeter', 'Corners, or a closed outline', ['first-point', 'next-point', 'object'], inquiry),
  define('ID', [], 'Measure', identify, 'Show the coordinates of a point', 'Point', ['point'], inquiry),
  define('DIMALIGNED', ['DAL'], 'Measure', alignedDimension, 'Draw a dimension along a line', 'Two points, then the dimension line position', ['first-origin', 'second-origin', 'object', 'line-location']),

  define('ZOOM', ['Z'], 'View', zoom, 'Change the view', 'Window or option', ['first-corner', 'opposite-corner', SELECT], { ...inquiry, transparent: true }),
  define('REGEN', ['RE'], 'View', regenerate, 'Redraw the display', 'Nothing', [], { ...instant, transparent: true }),
  define('LAYER', ['LA'], 'View', layers, 'Show or hide the list of layers', 'Nothing', [], { ...instant, transparent: true }),
  define('UNDO', ['U'], 'View', undo, 'Undo the last edit', 'Nothing', [], { ...instant, keys: 'Ctrl+Z' }),
  define('REDO', [], 'View', redo, 'Redo the last undone edit', 'Nothing', [], { ...instant, keys: 'Ctrl+Y' }),
  define('SAVE', [], 'View', save, 'Save the edits', 'Nothing', [], { ...instant, keys: 'Ctrl+S' }),
  define('SAVEAS', [], 'View', saveAs, 'Save the drawing as a copy with another name', 'Nothing', [], { ...instant, keys: 'Ctrl+Shift+S' }),
  define('CHECKPOINT', [], 'View', checkpoint, 'Keep the drawing as it is now, to come back to later', 'Nothing', [], { ...instant }),
  define('SECTION', [], 'View', section, 'Divide the drawing into sections, and open, hide or lock them', 'Nothing', [], { ...instant }),
  define('NOTE', [], 'View', note, 'Write a note about the drawing, a section or a place', 'Nothing', [], { ...instant }),
  define('XREF', ['XR'], 'View', references, 'Show other drawings underneath, read-only', 'Nothing', [], { ...instant }),
  define('OPEN', [], 'View', open, 'Go to the list of projects and drawings', 'Nothing', [], { ...instant, keys: 'Ctrl+O' }),
];

/** Names and aliases to commands. Lookup ignores case. */
export class CommandRegistry {
  private readonly commands = new Map<string, CommandDefinition>();
  private readonly words = new Map<string, CommandDefinition>();
  /** Aliases that could not be used, with the reason. */
  readonly conflicts: string[] = [];

  /**
   * `custom` maps an alias to a command name. It may take over a built-in alias but never a full command name.
   * `disabled` names the commands an administrator switched off. They are still found by name, so that the session can say why they do not run.
   */
  constructor(commands: readonly CommandDefinition[] = COMMANDS, custom: Readonly<Record<string, string>> = {}, private readonly disabled: ReadonlySet<string> = new Set()) {
    for (const command of commands) {
      if (this.commands.has(command.name)) throw new Error(`The command ${command.name} is defined twice.`);
      this.commands.set(command.name, command);
      this.words.set(command.name, command);
    }
    for (const command of commands) for (const alias of command.aliases) {
      const taken = this.words.get(alias);
      if (taken) throw new Error(`The alias ${alias} belongs to both ${taken.name} and ${command.name}.`);
      this.words.set(alias, command);
    }
    for (const [raw, target] of Object.entries(custom)) {
      const alias = raw.trim().toUpperCase(), command = this.commands.get(target.trim().toUpperCase());
      if (!/^[A-Z][A-Z0-9]*$/.test(alias)) this.conflicts.push(`${raw} is not a valid alias. Use letters and digits, starting with a letter.`);
      else if (!command) this.conflicts.push(`${alias} points to ${target}, which is not a command.`);
      else if (this.commands.has(alias)) this.conflicts.push(`${alias} is the name of a command, so it cannot be an alias.`);
      else this.words.set(alias, command);
    }
  }

  all() { return [...this.commands.values()]; }
  allows(command: CommandDefinition) { return !this.disabled.has(command.name); }
  find(word: string) { return this.words.get(word.trim().toUpperCase()); }
  aliasesOf(command: CommandDefinition) { return [...this.words].filter(([word, target]) => target === command && word !== command.name).map(([word]) => word); }

  /** Commands that start with the typed letters. An exact alias comes first. */
  complete(text: string): CommandDefinition[] {
    const word = text.trim().toUpperCase();
    if (!word) return [];
    const exact = this.words.get(word);
    const rest = [...this.words].filter(([name, command]) => name.startsWith(word) && command !== exact).map(([, command]) => command);
    return [...new Set([...(exact ? [exact] : []), ...rest])].filter(command => this.allows(command));
  }
}

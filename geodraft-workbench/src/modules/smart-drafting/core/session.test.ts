import { describe, expect, it } from 'vitest';
import { COMMANDS, CommandRegistry } from './commands/registry';
import { LOCKED_VERTICES } from './drawing';
import { arc, node, type ArcElement } from './geometry/element';
import { pathFromPoints, pathLength, pathOf } from './geometry/path';
import type { Vec } from './geometry/vec';
import type { SnapMode } from './snap/snap';
import { testLine, testSession } from './test-host';

const FT = 0.3048;
const ft = (points: Vec[]) => pathFromPoints(points.map(([x, y]): Vec => [x * FT, y * FT]));
const at = (x: number, y: number): Vec => [x * FT, y * FT];
const line = (id: string, points: Vec[], layer?: string, properties?: Record<string, unknown>) => testLine(id, ft(points), layer, properties);
/** The last point the running command took, in feet. */
const taken = (t: ReturnType<typeof testSession>) => t.session.state.prompt!.base!.map(v => Math.round(v / FT * 1e3) / 1e3 + 0);
const noSnap = (t: ReturnType<typeof testSession>) => { t.session.configure({ snap: false, confirmEdits: false }); return t; };

describe('command registry', () => {
  const required: Record<string, string> = {
    FILLET: 'F', CHAMFER: 'CHA', MOVE: 'M', STRETCH: 'S', OFFSET: 'O', TRIM: 'TR', EXTEND: 'EX', JOIN: 'J', BREAK: 'BR',
    PEDIT: 'PE', ALIGN: 'AL', ROTATE: 'RO', SCALE: 'SC', COPY: 'CO', MIRROR: 'MI', ERASE: 'E', DIST: 'DI', DIMALIGNED: 'DAL', AREA: 'AA', ID: 'ID', ZOOM: 'Z', REGEN: 'RE',
  };

  it.each(Object.entries(required))('%s answers to %s in any case', (name, alias) => {
    const registry = new CommandRegistry();
    for (const word of [name, alias, alias.toLowerCase(), ` ${name.toLowerCase()} `]) expect(registry.find(word)?.name).toBe(name);
  });

  it('takes custom aliases and reports the ones it cannot use', () => {
    const registry = new CommandRegistry(COMMANDS, { f: 'OFFSET', MOVE: 'COPY', xx: 'NOPE', '9a': 'COPY' });
    expect(registry.find('f')?.name).toBe('OFFSET');
    expect(registry.find('MOVE')?.name).toBe('MOVE');
    expect(registry.conflicts).toHaveLength(3);
  });

  it('completes names and puts an exact alias first', () => {
    expect(new CommandRegistry().complete('e').map(command => command.name)).toEqual(['ERASE', 'EXTEND']);
    expect(new CommandRegistry().complete('')).toEqual([]);
  });

  it('describes every command', () => {
    for (const command of COMMANDS) {
      expect(command.summary.length).toBeGreaterThan(5);
      expect(new Set(command.states).size).toBe(command.states.length);
    }
  });
});

describe('command line', () => {
  it('runs the fillet flow: alias, radius, two objects, preview, confirm', () => {
    const t = testSession([line('a', [[0, 0], [50, 0]]), line('b', [[60, 10], [60, 60]])]);
    const states: (string | undefined)[] = [];
    const note = () => states.push(t.session.state.prompt?.state);
    t.type('f'); note();
    t.type('R'); note();
    t.type('10'); note();
    t.click(at(5, 0)); note();
    t.click(at(60, 50)); note();
    expect(states).toEqual(['first-object', 'radius', 'first-object', 'second-object', 'confirm']);
    expect(t.steps()).toBe(0);
    expect(t.session.preview()!.paths!.filter(item => item.style === 'new')).toHaveLength(3);
    t.session.enter();
    expect(t.session.state.command).toBeNull();
    expect(t.steps()).toBe(1);
    expect(t.feet('a')).toEqual([[0, 0], [50, 0]]);
    expect(t.feet('b')).toEqual([[60, 10], [60, 60]]);
    const round = t.drawing.get('n1')!.path.els[0] as ArcElement;
    expect(round.kind).toBe('arc');
    expect(round.r / FT).toBeCloseTo(10, 4);
  });

  it('reads absolute, relative, polar and geographic input, and direct distance', () => {
    const t = noSnap(testSession([]));
    const points = ['1010,2020', '@10,5', '@20<90', '25', 'LL 42.4, -87.9'].map((text, i) => {
      if (!i) t.type('DI');
      if (text === '25') t.hover(at(60, 45));
      t.type(text);
      const point = taken(t);
      if (!i) t.type('M');
      return point;
    });
    expect(points).toEqual([[10, 20], [20, 25], [20, 45], [45, 45], [0, 0]]);
  });

  it('accepts other units and feet with inches', () => {
    const t = noSnap(testSession([]));
    t.type('DI', '1000,2000', 'M', '@3.048m,0');
    expect(taken(t)).toEqual([10, 0]);
    t.type("@5'6\",0");
    expect(taken(t)).toEqual([15.5, 0]);
  });

  it('explains wrong input and keeps waiting in the same state', () => {
    const t = noSnap(testSession([]));
    t.type('nothing');
    expect(t.last()).toMatchObject({ tone: 'error' });
    t.type('DI', '1000,2000', '@5<', 'banana', '1,2,3');
    expect(t.session.state.history.filter(item => item.tone === 'error')).toHaveLength(4);
    expect(t.session.state.prompt?.state).toBe('next-point');
  });

  it('refuses absolute coordinates when the drawing grid is not verified', () => {
    const t = noSnap(testSession([], { drawingFrame: () => null }));
    t.type('DI', '1000,2000');
    expect(t.last()?.text).toContain('not verified');
    t.type('LL 42.4, -87.9', 'M', '@10,0');
    expect(taken(t)).toEqual([10, 0]);
  });

  it('repeats the last command with Enter and cancels with Escape without a trace', () => {
    const t = noSnap(testSession([line('a', [[0, 0], [10, 0]])])), before = t.lines();
    for (const { name } of COMMANDS.filter(command => command.states.length)) {
      t.type(name);
      expect(t.session.state.command).toBe(name);
      t.session.escape();
      expect(t.session.state.command).toBeNull();
    }
    t.type('M');
    t.session.escape();
    t.session.enter();
    expect(t.session.state.command).toBe('MOVE');
    t.session.escape();
    t.session.escape();
    expect(t.lines()).toBe(before);
    expect(t.steps()).toBe(0);
  });

  it('never shows a state that the registry does not list', () => {
    const t = testSession([line('a', [[0, 0], [50, 0], [50, 50]]), line('b', [[60, 10], [60, 60]]), testLine('c', pathFromPoints([[20, 20], [25, 20], [25, 25]], true))]);
    for (const command of COMMANDS) {
      const seen = new Set<string>();
      const stop = t.session.subscribe(() => { if (t.session.state.command === command.name && t.session.state.prompt) seen.add(t.session.state.prompt.state); });
      for (const keys of [[], ['R'], ['D'], ['T'], ['P'], ['C'], ['A'], ['I'], ['F']]) {
        t.type(command.name);
        keys.forEach(key => t.type(key));
        for (const point of [at(5, 0), at(50, 20), at(60, 30), at(70, 35), at(5, 30)]) if (t.session.busy) t.click(point);
        for (let i = 0; i < 4 && t.session.busy; i++) t.session.enter();
        t.session.escape(); t.session.escape(); t.session.clearSelection();
      }
      stop();
      expect([...seen].filter(state => !command.states.includes(state)), command.name).toEqual([]);
    }
    expect(t.log().filter(text => text.includes('internal error'))).toEqual([]);
    // About 1,700 clicks and inputs. Each takes a millisecond, but a busy computer needs more than the usual 5 seconds for all.
  }, 30_000);

  it('zooms inside another command and comes back to it', () => {
    const t = noSnap(testSession([line('a', [[0, 0], [10, 0]])]));
    t.type('DI', '1000,2000', "'z", 'E');
    expect(t.zooms).toHaveLength(1);
    expect(t.session.state).toMatchObject({ command: 'DIST', prompt: { state: 'next-point' } });
    t.type('M', '@5,5');
    expect(taken(t)).toEqual([5, 5]);
  });

  it('takes Window in ZOOM, although the prompt asks for a window already', () => {
    const t = noSnap(testSession([line('a', [[0, 0], [10, 0]])]));
    t.type('Z', 'W', '1000,2000', '@10,10');
    expect(t.zooms).toHaveLength(1);
    expect(t.zooms[0]).toMatchObject({ maxX: expect.closeTo(10 * FT, 6), maxY: expect.closeTo(10 * FT, 6) });
  });
});

describe('editing commands', () => {
  const pick = (t: ReturnType<typeof testSession>, ...ids: string[]) => t.session.select(ids);

  it('moves, copies, rotates, scales and mirrors', () => {
    const t = noSnap(testSession([line('a', [[0, 0], [10, 0]])]));
    pick(t, 'a'); t.type('M', '1000,2000', '@5,5');
    expect(t.feet('a')).toEqual([[5, 5], [15, 5]]);
    pick(t, 'a'); t.type('CO', '1000,2000', '@0,10', '@0,20', '');
    expect([t.feet('n1'), t.feet('n2')]).toEqual([[[5, 15], [15, 15]], [[5, 25], [15, 25]]]);
    pick(t, 'a'); t.type('RO', '1005,2005', '90');
    expect(t.feet('a')).toEqual([[5, 5], [5, 15]]);
    pick(t, 'a'); t.type('SC', '1005,2005', '2');
    expect(t.feet('a')).toEqual([[5, 5], [5, 25]]);
    pick(t, 'a'); t.type('MI', '1000,2000', '@0,10', '');
    expect(t.feet('n3')).toEqual([[-5, 5], [-5, 25]]);
    expect(t.steps()).toBe(6);
  });

  it('rotates and scales against a reference', () => {
    const t = noSnap(testSession([line('a', [[0, 0], [10, 0]])]));
    pick(t, 'a'); t.type('RO', '1000,2000', 'R', '30', '75');
    expect(t.feet('a')[1]).toEqual([7.071, 7.071]);
    pick(t, 'a'); t.type('SC', '1000,2000', 'R', '10', '25');
    expect(pathLength(t.drawing.get('a')!.path) / FT).toBeCloseTo(25, 4);
  });

  it('stretches only the vertices in the window', () => {
    const t = noSnap(testSession([line('a', [[0, 0], [20, 0], [40, 0]]), line('b', [[40, 0], [40, 30]])])), kept = t.lines()[0].points.slice(0, 2);
    t.type('S');
    t.click(at(45, 5), at(35, -5));
    t.session.enter();
    t.type('1000,2000', '@0,3');
    expect(t.feet('a')).toEqual([[0, 0], [20, 0], [40, 3]]);
    expect(t.feet('b')).toEqual([[40, 3], [40, 30]]);
    expect(t.lines()[0].points.slice(0, 2)).toEqual(kept);
  });

  it('selects with a window and with a crossing window', () => {
    const t = testSession([line('a', [[0, 0], [10, 0]]), line('b', [[5, -20], [5, 20]])]);
    t.click(at(-2, 5), at(12, -5));
    expect(t.session.state.selection.ids).toEqual(['a']);
    t.session.clearSelection();
    t.click(at(12, 5), at(-2, -5));
    expect(t.session.state.selection.ids).toEqual(['a', 'b']);
  });

  it('offsets, trims, extends, breaks and joins', () => {
    const t = noSnap(testSession([line('a', [[0, 0], [100, 0]]), line('b', [[50, -20], [50, 20]])]));
    t.type('O', '12'); t.click(at(20, 0), at(20, 5)); t.session.enter();
    expect(t.feet('n1')).toEqual([[0, 12], [100, 12]]);
    expect(t.drawing.get('n1')!.properties).toMatchObject({ source: 'smart_drafting', copied_from: 'a' });
    t.type('TR'); t.click(at(80, 0)); t.session.enter();
    expect(t.feet('a')).toEqual([[0, 0], [50, 0]]);
    pick(t, 'b'); t.type('M', '1050,2000', '1080,2000', 'EX'); t.click(at(40, 0)); t.session.enter();
    expect(t.feet('a')).toEqual([[0, 0], [80, 0]]);
    t.type('BR'); t.click(at(20, 0)); t.type('S');
    expect([t.feet('a'), t.feet('n2')]).toEqual([[[0, 0], [20, 0]], [[20, 0], [80, 0]]]);
    pick(t, 'a', 'n2'); t.type('J', '0');
    expect(t.feet('a')).toEqual([[0, 0], [20, 0], [80, 0]]);
    expect(t.drawing.get('n2')).toBeUndefined();
  });

  it('closes, simplifies and reverses with PEDIT', () => {
    const t = noSnap(testSession([line('a', [[0, 0], [10, 0], [20, 0], [20, 20]])]));
    pick(t, 'a'); t.type('PE', 'S', '0.1', 'C', 'X');
    expect(t.drawing.get('a')!.path.closed).toBe(true);
    expect(t.feet('a')).toEqual([[0, 0], [20, 0], [20, 20]]);
  });

  it('aligns to two points and scales only when asked', () => {
    const t = noSnap(testSession([line('a', [[0, 0], [10, 0]])]));
    pick(t, 'a'); t.type('AL', '1000,2000', '1100,2000', '1010,2000', '1100,2020', 'N');
    expect(t.feet('a')).toEqual([[100, 0], [100, 10]]);
    pick(t, 'a'); t.type('AL', '1100,2000', '1000,2000', '1100,2010', '1020,2000', 'Y');
    expect(t.feet('a')).toEqual([[0, 0], [20, 0]]);
  });

  it('undoes and redoes one command at a time', () => {
    const t = noSnap(testSession([line('a', [[0, 0], [10, 0]])]));
    pick(t, 'a'); t.type('M', '1000,2000', '@5,0'); t.type('M', '1000,2000', '@0,5');
    t.type('U');
    expect(t.feet('a')).toEqual([[5, 0], [15, 0]]);
    expect(t.last()?.text).toContain('Undone: 1 line moved');
    t.type('U', 'U');
    expect(t.feet('a')).toEqual([[0, 0], [10, 0]]);
    expect(t.last()?.text).toBe('Nothing to undo.');
    t.type('REDO', 'REDO');
    expect(t.feet('a')).toEqual([[5, 5], [15, 5]]);
  });

  it('measures without changing anything', () => {
    const t = noSnap(testSession([testLine('a', ft([[0, 0], [10, 0], [10, 10], [0, 10]]), 'x'), testLine('h', pathFromPoints([[20, 0], [30, 0], [30, 10], [20, 10]], true))]));
    t.type('DI', '1000,2000', '1003,2004');
    expect(t.last()?.text).toBe('Distance 5.00 ft, angle 53.13°, ΔX 3.00 ft, ΔY 4.00 ft');
    t.type('AA', 'O'); t.click([25, 0]);
    expect(t.last()?.text).toBe('Area 1076.4 sq ft, perimeter 131.23 ft');
    t.type('ID', '1000,2000');
    expect(t.last()?.text).toBe('X 1000.000, Y 2000.000, latitude 42.40000000, longitude -87.90000000');
    expect(t.steps()).toBe(0);
  });

  it('draws an aligned dimension', () => {
    const t = noSnap(testSession([]));
    t.type('DAL', '1000,2000', '1030,2040', '1000,2010');
    expect(t.drawing.get('n1')).toMatchObject({ layer: 'drafted_dimensions', properties: { operation: 'DIMALIGNED' } });
    expect((t.drawing.get('n1')!.properties.measured_m as number) / FT).toBeCloseTo(50, 6);
  });
});

describe('vertices and corrections', () => {
  it('drags one grip and leaves the other vertices exactly as they were', () => {
    const t = noSnap(testSession([line('a', [[0, 0], [20, 0], [40, 0]])])), before = t.lines()[0].points;
    t.session.select(['a']);
    t.click(at(20, 0));
    expect(t.session.state.command).toBe('GRIP');
    t.click(at(20, 6));
    const after = t.lines()[0].points;
    expect([after[0], after[2]]).toEqual([before[0], before[2]]);
    expect(t.feet('a')[1]).toEqual([20, 6]);
  });

  it('moves several selected vertices together', () => {
    const t = noSnap(testSession([line('a', [[0, 0], [20, 0], [40, 0], [60, 0]])]));
    t.session.select(['a']);
    t.session.click(at(20, 0), 0.05, true);
    t.session.click(at(40, 0), 0.05, true);
    t.click(at(40, 0), at(40, 5));
    expect(t.feet('a')).toEqual([[0, 0], [20, 5], [40, 5], [60, 0]]);
  });

  it('locks a vertex against every edit until it is unlocked', () => {
    const t = noSnap(testSession([line('a', [[0, 0], [20, 0], [40, 0]])]));
    t.type('LV'); t.click(at(20, 0)); t.session.enter();
    expect(t.drawing.get('a')!.properties[LOCKED_VERTICES]).toHaveLength(1);
    t.session.select(['a']); t.type('M', '1000,2000', '@0,5');
    expect(t.last()).toMatchObject({ tone: 'error' });
    expect(t.feet('a')[1]).toEqual([20, 0]);
    t.session.clearSelection();
    t.type('LV'); t.click(at(20, 0)); t.session.enter();
    t.session.select(['a']); t.type('M', '1000,2000', '@0,5');
    expect(t.feet('a')).toEqual([[0, 5], [20, 5], [40, 5]]);
  });

  it('adds and deletes vertices and bends a segment', () => {
    const t = noSnap(testSession([line('a', [[0, 0], [40, 0]])]));
    t.type('AV'); t.click(at(10, 0)); t.session.enter();
    expect(t.feet('a')).toEqual([[0, 0], [10, 0], [40, 0]]);
    t.type('DV'); t.click(at(10, 0)); t.session.enter();
    expect(t.feet('a')).toEqual([[0, 0], [40, 0]]);
    t.type('SA'); t.click(at(10, 0)); t.type('1020,2020');
    expect((t.drawing.get('a')!.path.els[0] as ArcElement).r / FT).toBeCloseTo(20, 4);
  });

  it('eases neighbours along within the influence distance', () => {
    const t = noSnap(testSession([line('a', [[0, 0], [10, 0], [20, 0], [30, 0], [40, 0]])])), before = t.lines()[0].points;
    t.type('DF'); t.click(at(20, 0)); t.type('I', '15', 'F', 'L', '@0,3');
    expect(t.feet('a')).toEqual([[0, 0], [10, 1], [20, 3], [30, 1], [40, 0]]);
    expect([t.lines()[0].points[0], t.lines()[0].points[4]]).toEqual([before[0], before[4]]);
  });

  it('snaps vertices within the ground distance whatever the zoom', () => {
    const t = noSnap(testSession([line('a', [[0, 1], [50, 1.5], [100, 5]]), line('ref', [[0, 0], [100, 0]], 'plat_row_edges')]));
    t.session.select(['a'], new Map([['a', new Set([0, 1, 2])]]));
    t.type('VS', 'E');
    expect(t.feet('a')).toEqual([[0, 0], [50, 0], [100, 5]]);
  });

  it('shifts a road as a pair and refuses to move one edge of a verified road', () => {
    const road = (id: string, y: number, layer: string) => line(id, [[0, y], [150, y], [300, y]], layer, { road: 'Main St' });
    const t = noSnap(testSession([road('c', 0, 'plat_boc_centerlines'), road('l', 10, 'plat_boc_edges'), road('r', -10, 'plat_boc_edges')],
      { verifiedWidths: () => [{ key: 'Main St', kind: 'BOC', widthM: 20 * FT, source: 'field survey' }] }));
    t.session.select(['l']); t.type('M', '1000,2000', '@0,2');
    expect(t.last()?.text).toContain('Use PAIRSHIFT');
    expect(t.steps()).toBe(0);
    t.session.clearSelection();
    t.type('PS'); t.click(at(100, 10)); t.type('2');
    expect([t.feet('c')[0], t.feet('l')[0], t.feet('r')[0]]).toEqual([[0, 2], [0, 12], [0, -8]]);
    expect(t.last()?.text).toContain('width stays 20.00 ft');
    expect(t.steps()).toBe(1);
  });

  it('fits an arc to the vertices of a curve', () => {
    const curve = Array.from({ length: 10 }, (_, i): Vec => [100 * Math.sin(i * 0.1), 100 - 100 * Math.cos(i * 0.1)]);
    const t = noSnap(testSession([line('a', [[-50, 0], ...curve])]));
    t.type('CF'); t.click(at(...curve[0]), at(...curve[9]));
    expect(t.feet('a')).toHaveLength(3);
    expect((t.drawing.get('a')!.path.els[1] as ArcElement).r / FT).toBeCloseTo(100, 2);
  });

  it('keeps arcs when a line with arcs is moved', () => {
    const curve = pathOf([arc(node([10, 0]), node([0, 10]), [0, 0], Math.PI / 2)]);
    const t = noSnap(testSession([testLine('a', curve)]));
    t.session.select(['a']); t.type('M', '1000,2000', '@5,0');
    expect(t.drawing.get('a')!.path.els[0]).toMatchObject({ kind: 'arc' });
  });
});

describe('fillet where a road goes on', () => {
  const fillet = (t: ReturnType<typeof testSession>, ...picks: Vec[]) => { t.session.configure({ snap: false }); t.type('f'); t.click(...picks); };

  it('leaves the main line of a T junction whole and trims the side line', () => {
    const t = testSession([line('main', [[0, 0], [100, 0], [200, 0]]), line('side', [[60, 80], [60, 1]])]);
    fillet(t, at(40, 0), at(60, 40));
    expect(t.session.state.prompt?.text).toContain('stays whole');
    t.session.enter();
    expect(t.feet('main')).toEqual([[0, 0], [100, 0], [200, 0]]);
    expect(t.feet('side')).toEqual([[60, 80], [60, 10]]);
    expect(t.feet('n1')).toEqual(expect.arrayContaining([[50, 0], [60, 10]]));
  });

  it('gives the same result when the lines are picked the other way around', () => {
    const t = testSession([line('main', [[0, 0], [100, 0], [200, 0]]), line('side', [[60, 80], [60, 1]])]);
    fillet(t, at(60, 40), at(90, 0));
    t.session.enter();
    expect(t.feet('main')).toHaveLength(3);
    expect(t.feet('n1')).toEqual(expect.arrayContaining([[70, 0], [60, 10]]));
  });

  it('still trims a short end that was drawn past the corner', () => {
    const t = testSession([line('a', [[0, 0], [75, 0]]), line('b', [[60, 80], [60, -15]])]);
    fillet(t, at(40, 0), at(60, 40));
    t.session.enter();
    expect([t.feet('a'), t.feet('b')]).toEqual([[[0, 0], [50, 0]], [[60, 80], [60, 10]]]);
  });

  it('only adds the arc where both lines go on', () => {
    const t = testSession([line('a', [[0, 0], [200, 0]]), line('b', [[60, 80], [60, -80]])]);
    fillet(t, at(40, 0), at(60, 40));
    expect(t.session.state.prompt?.text).toContain('Both lines');
    t.session.enter();
    expect([t.feet('a'), t.feet('b')]).toEqual([[[0, 0], [200, 0]], [[60, 80], [60, -80]]]);
    expect(t.drawing.get('n1')).toBeDefined();
  });
});

describe('picking vertices for VSNAP', () => {
  const start = () => { const t = testSession([line('base', [[-50, 0], [50, 0]]), line('up', [[0, 30], [0, 1.5]])]); t.session.configure({ snap: false }); t.type('VS'); return t; };

  it.each([['left to right', at(-3, 4), at(3, 0.8)], ['right to left', at(3, 4), at(-3, 0.8)]])('takes an end in a window drawn %s', (_, a, b) => {
    const t = start();
    t.click(a, b); t.type('E'); t.session.enter();
    expect(t.feet('up')).toEqual([[0, 30], [0, 0]]);
  });

  it('says so when the window holds no vertex, and keeps asking', () => {
    const t = start();
    t.click(at(10, 5), at(20, -5));
    expect(t.last()).toMatchObject({ tone: 'error', text: expect.stringContaining('No vertex') });
    expect(t.session.state.prompt?.state).toBe('select-vertices');
  });

  it('takes only the clicked vertex', () => {
    // Both ends of the line are close enough to another line to be moved.
    const t = testSession([line('base', [[-50, 0], [50, 0]]), line('top', [[-50, 31], [50, 31]]), line('up', [[0, 30], [0, 1.5]])]);
    t.session.configure({ snap: false }); t.type('VS');
    t.click(at(0.2, 1.7)); t.type('E'); t.session.enter();
    expect(t.feet('up')).toEqual([[0, 30], [0, 0]]);
  });

  it('starts a window on a line when no vertex is near the click', () => {
    const t = start();
    t.click(at(-3, 0));
    expect(t.session.state.window).not.toBeNull();
    t.click(at(3, 4)); t.type('E'); t.session.enter();
    expect(t.feet('up')).toEqual([[0, 30], [0, 0]]);
  });
});

describe('snapping while drafting', () => {
  it('uses the exact stored coordinate of the vertex it snapped to', () => {
    const t = testSession([line('a', [[0, 0], [33.333, 12.7]])]);
    t.type('DAL'); t.click(at(33.2, 12.6)); t.type('@5,0', '1036,2020');
    expect(t.lines()[1].points[0]).toEqual(t.lines()[0].points[1]);
  });

  it('takes a snap mode for one point only', () => {
    const t = testSession([line('a', [[0, 0], [40, 0]])]);
    t.session.configure({ modes: ['END'] as SnapMode[] });
    t.type('DI', 'mid');
    expect(t.session.state.override).toBe('MID');
    t.click(at(20.5, 0.4));
    expect(t.session.state.override).toBeNull();
    expect(taken(t)).toEqual([20, 0]);
  });

  it('finds the middle of two points', () => {
    const t = testSession([line('a', [[0, 0], [40, 0]]), line('b', [[0, 30], [40, 30]])]);
    t.type('DI', 'm2p'); t.click(at(0, 0), at(40, 30));
    expect(taken(t)).toEqual([20, 15]);
  });

  it('tracks from a point the cursor rested on', () => {
    const t = testSession([line('a', [[0, 0], [40, 10]])]);
    t.type('DI'); t.hover(at(40, 10)); t.session.dwell();
    t.hover(at(60, 10.2));
    expect(t.session.cursor?.snap).toMatchObject({ kind: 'TRACK' });
    t.click(at(60, 10.2));
    expect(taken(t)).toEqual([60, 10]);
  });
});

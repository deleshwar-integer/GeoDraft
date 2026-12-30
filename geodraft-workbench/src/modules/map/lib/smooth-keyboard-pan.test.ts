import type L from 'leaflet';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installSmoothKeyboardPan } from './smooth-keyboard-pan';

function setup() {
  const host = new EventTarget();
  const win = new EventTarget();
  const doc = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', doc);
  const events = new Map<string, () => void>();
  const emit = (name: string) => events.get(name)?.();
  const map = {
    getContainer: () => host,
    panBy: vi.fn(),
    stop: vi.fn(() => emit('moveend')),
    on: (name: string, handler: () => void) => events.set(name, handler),
    off: (name: string) => events.delete(name),
  };
  const cleanup = installSmoothKeyboardPan(map as unknown as L.Map);
  const key = (type: string, name: string, options = {}) => {
    const event = Object.assign(new Event(type, { cancelable: true }), {
      key: name, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, ...options,
    });
    (type === 'keydown' ? host : win).dispatchEvent(event);
    return event;
  };
  return { host, win, doc, map, emit, key, cleanup };
}
afterEach(() => vi.unstubAllGlobals());

describe('smooth map keyboard navigation', () => {
  it('starts immediately, ignores OS repeat and continues until key release', () => {
    const { map, key, emit, cleanup } = setup();
    expect(key('keydown', 'ArrowRight').defaultPrevented).toBe(true);
    key('keydown', 'ArrowRight', { repeat: true });
    expect(map.panBy).toHaveBeenCalledTimes(1);
    expect(map.panBy.mock.calls[0][0]).toEqual([100, 0]);
    emit('moveend');
    expect(map.panBy).toHaveBeenCalledTimes(2);
    key('keyup', 'ArrowRight');
    expect(map.stop).toHaveBeenCalledTimes(1);
    emit('moveend');
    expect(map.panBy).toHaveBeenCalledTimes(2);
    cleanup();
  });
  it('normalizes diagonal speed and changes direction when one key is released', () => {
    const { map, key, cleanup } = setup();
    key('keydown', 'ArrowRight'); key('keydown', 'ArrowUp');
    const [x, y] = map.panBy.mock.lastCall![0] as number[];
    expect(Math.hypot(x, y)).toBeCloseTo(100);
    expect(y).toBeLessThan(0);
    key('keyup', 'ArrowRight');
    expect(map.panBy.mock.lastCall![0]).toEqual([0, -100]);
    cleanup();
  });
  it('keeps Shift faster and leaves modified shortcuts and zoom keys alone', () => {
    const { map, key, cleanup } = setup();
    expect(key('keydown', '+').defaultPrevented).toBe(false);
    expect(key('keydown', 'ArrowLeft', { ctrlKey: true }).defaultPrevented).toBe(false);
    expect(map.panBy).not.toHaveBeenCalled();
    key('keydown', 'ArrowLeft', { shiftKey: true });
    expect(map.panBy.mock.lastCall![0]).toEqual([-300, 0]);
    cleanup();
  });
  it.each(['blur', 'pointercancel'])('stops on window %s and cannot remain stuck', name => {
    const { map, key, win, emit, cleanup } = setup();
    key('keydown', 'ArrowDown'); win.dispatchEvent(new Event(name)); emit('moveend');
    expect(map.stop).toHaveBeenCalledTimes(1);
    expect(map.panBy).toHaveBeenCalledTimes(1);
    cleanup();
  });
  it('does not pan during pointer editing, resumes after release, and stops on wheel', () => {
    const { map, host, win, key, cleanup } = setup();
    host.dispatchEvent(new Event('pointerdown'));
    key('keydown', 'ArrowRight');
    expect(map.panBy).not.toHaveBeenCalled();
    win.dispatchEvent(new Event('pointerup'));
    key('keydown', 'ArrowRight');
    expect(map.panBy).toHaveBeenCalledTimes(1);
    host.dispatchEvent(new Event('wheel'));
    expect(map.stop).toHaveBeenCalledTimes(1);
    cleanup();
  });
  it('leaves typing and control navigation untouched', () => {
    const { host, map, cleanup } = setup();
    class Control { closest() { return this; } }
    vi.stubGlobal('Element', Control);
    const event = Object.assign(new Event('keydown', { cancelable: true }), { key: 'ArrowRight' });
    Object.defineProperty(event, 'target', { value: new Control() });
    host.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(map.panBy).not.toHaveBeenCalled();
    cleanup();
  });
  it('stops when hidden and removes all handlers on disposal', () => {
    const { map, key, doc, emit, cleanup } = setup();
    key('keydown', 'ArrowRight'); doc.hidden = true;
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(map.stop).toHaveBeenCalledTimes(1);
    cleanup(); doc.hidden = false; key('keydown', 'ArrowRight'); emit('moveend');
    expect(map.panBy).toHaveBeenCalledTimes(1);
  });
});

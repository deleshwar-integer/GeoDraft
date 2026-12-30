import { keyOwner } from '../lib/keyboard';
import type { DraftingWorkspace } from '../state/workspace';
import type { MapView, Pixel } from './view';

/** A press that moves less than this is a click. */
const DRAG_PX = 4;
/** Resting this long on a snap point makes it the start of alignment paths. */
const DWELL_MS = 350;

interface PointerOptions {
  view: MapView;
  workspace: DraftingWorkspace;
  /** Shift and the right button. */
  onSnapMenu(at: Pixel): void;
  onPress(): void;
}

/**
 * The mouse while drafting. The left button belongs to the drafting session. The wheel and the middle button stay with
 * the map, so zooming and panning work as before. Events are caught before the map and its other layers see them.
 */
export function attachPointer(container: HTMLElement, { view, workspace, onSnapMenu, onPress }: PointerOptions): () => void {
  const { session } = workspace;
  let press: { at: Pixel; dragging: 'window' | 'grip' | null } | null = null;
  /** The button was released and the click that follows has not come yet. */
  let clickFollows = false;
  let frame = 0, latest: Pixel | null = null, dwell: ReturnType<typeof setTimeout> | undefined;

  const pixelOf = (event: MouseEvent): Pixel => { const { x, y } = view.map.mouseEventToContainerPoint(event); return [x, y]; };
  const onControl = (event: Event) => event.target instanceof Element && !!event.target.closest('.leaflet-control, button, a');
  const hover = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    if (latest) session.hover(view.toWork(latest), view.pixelSize(latest));
  };

  const onMove = (event: MouseEvent) => {
    // The map needs these events for as long as the middle button drags it.
    if (event.buttons & 4) return;
    event.stopPropagation();
    if (onControl(event) && !press) { session.leave(); latest = null; return; }
    latest = pixelOf(event);
    clearTimeout(dwell);
    dwell = setTimeout(() => session.dwell(), DWELL_MS);
    if (press && !press.dragging && Math.hypot(latest[0] - press.at[0], latest[1] - press.at[1]) > DRAG_PX) startDrag(press);
    frame ||= requestAnimationFrame(hover);
  };

  function startDrag(from: NonNullable<typeof press>) {
    const { prompt, window } = session.getState();
    if (window) return;
    session.hover(view.toWork(from.at), view.pixelSize(from.at));
    const grip = session.getCursor()?.grip;
    if (!prompt && grip) {
      session.startGrip(grip);
      from.dragging = 'grip';
    } else if (!prompt || prompt.accepts.includes('objects')) {
      session.openWindow(view.toWork(from.at));
      from.dragging = 'window';
    }
  }

  const onDown = (event: MouseEvent) => {
    if (onControl(event)) return;
    // Stops the browser's own scrolling with the middle button. The map still gets the event.
    if (event.button === 1) { event.preventDefault(); return; }
    event.stopPropagation();
    event.preventDefault();
    // The browser would have moved the focus off a button or a text field. The command line keeps it.
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && keyOwner(focused) !== 'command-line') focused.blur();
    onPress();
    if (event.button === 0) press = { at: pixelOf(event), dragging: null };
  };

  const onUp = (event: MouseEvent) => {
    if (event.button !== 0 || !press) return;
    event.stopPropagation();
    const { dragging } = press, at = pixelOf(event), p = view.toWork(at), size = view.pixelSize(at);
    press = null;
    clickFollows = true;
    latest = at;
    hover();
    if (dragging === 'window') session.closeWindow(p, event.shiftKey);
    else session.click(p, size, event.shiftKey);
  };

  const onContext = (event: MouseEvent) => {
    if (onControl(event)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.shiftKey) onSnapMenu(pixelOf(event));
    else if (session.busy) workspace.input.submit();
  };

  const swallow = (event: Event) => { clickFollows = false; if (!onControl(event)) event.stopPropagation(); };
  // After zooming or panning another place is under the pointer, although it did not move.
  const onMapMove = () => { if (latest) frame ||= requestAnimationFrame(hover); };
  const onLeave = () => {
    clearTimeout(dwell);
    cancelAnimationFrame(frame);
    frame = 0;
    if (!press) { latest = null; session.leave(); }
  };

  container.addEventListener('mousemove', onMove, true);
  container.addEventListener('mousedown', onDown, true);
  container.addEventListener('contextmenu', onContext, true);
  container.addEventListener('click', swallow, true);
  container.addEventListener('dblclick', swallow, true);
  container.addEventListener('mouseleave', onLeave);
  view.map.on('move zoomend', onMapMove);
  // A drag may end outside the map.
  window.addEventListener('mouseup', onUp, true);
  return () => {
    // The press that ended the last command is still to be followed by its click, which must not reach the map either.
    if (clickFollows) setTimeout(() => container.removeEventListener('click', swallow, true));
    onLeave();
    view.map.off('move zoomend', onMapMove);
    container.removeEventListener('mousemove', onMove, true);
    container.removeEventListener('mousedown', onDown, true);
    container.removeEventListener('contextmenu', onContext, true);
    if (!clickFollows) container.removeEventListener('click', swallow, true);
    container.removeEventListener('dblclick', swallow, true);
    container.removeEventListener('mouseleave', onLeave);
    window.removeEventListener('mouseup', onUp, true);
    session.leave();
  };
}

/** Only follow the mouse, for the coordinates. The road editing tools have the clicks. */
export function watchPointer(container: HTMLElement, { view, workspace: { session } }: Pick<PointerOptions, 'view' | 'workspace'>): () => void {
  let frame = 0, latest: Pixel | null = null;
  const onMove = (event: MouseEvent) => {
    const { x, y } = view.map.mouseEventToContainerPoint(event);
    latest = [x, y];
    frame ||= requestAnimationFrame(() => { frame = 0; if (latest) session.hover(view.toWork(latest), view.pixelSize(latest)); });
  };
  const onLeave = () => { cancelAnimationFrame(frame); frame = 0; latest = null; session.leave(); };
  // The road editing tools ignore keys while a text field has the focus, so a press on the map takes it out of the command line.
  const onDown = () => { if (document.activeElement instanceof HTMLElement && keyOwner(document.activeElement) === 'command-line') document.activeElement.blur(); };
  container.addEventListener('mousemove', onMove, true);
  container.addEventListener('mousedown', onDown, true);
  container.addEventListener('mouseleave', onLeave);
  return () => {
    onLeave();
    container.removeEventListener('mousemove', onMove, true);
    container.removeEventListener('mousedown', onDown, true);
    container.removeEventListener('mouseleave', onLeave);
  };
}

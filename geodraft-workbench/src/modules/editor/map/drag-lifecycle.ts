import type L from 'leaflet';

export interface DragSteps {
  /** The drag began. Work out once what it will move. */
  start?(): void;
  /** Show the handle's newest position. Runs at most once per frame, however many pointer events arrive. */
  move(event: MouseEvent | undefined): void;
  /** The handle was let go. Confirm the edit from the handle's final position. */
  drop(event: MouseEvent | undefined): void;
  /**
   * Put the drawing back as it was before the drag. Runs after a cancel and after every drop: a confirmed edit draws
   * itself, and a drop that changed nothing leaves no trace.
   */
  reset(): void;
}

/** Releasing the button after Escape still clicks the map, which would drop the selection. */
function ignoreNextClick() {
  const ignore = (event: MouseEvent) => event.stopPropagation();
  window.addEventListener('click', ignore, { capture: true, once: true });
  window.addEventListener('pointerdown', () => window.removeEventListener('click', ignore, true), { capture: true, once: true });
}

/**
 * Runs one drag of a handle: start, any number of previews, then either a drop or a cancel.
 * Nothing is confirmed before the drop. Escape, or removing the handle mid-drag, cancels.
 */
export function trackDrag(marker: L.Marker, steps: DragSteps) {
  let origin = marker.getLatLng();
  let frame = 0;
  let pointer: MouseEvent | undefined;
  let dragging = false;

  function end() {
    dragging = false;
    cancelAnimationFrame(frame);
    frame = 0;
    window.removeEventListener('keydown', onKey, true);
  }

  function onKey(event: KeyboardEvent) {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    end();
    // Switching dragging off ends the gesture without a dragend event, so nothing is confirmed.
    marker.dragging?.disable();
    marker.setLatLng(origin);
    marker.dragging?.enable();
    ignoreNextClick();
    steps.reset();
  }

  marker.on('dragstart', () => {
    dragging = true;
    origin = marker.getLatLng();
    pointer = undefined;
    window.addEventListener('keydown', onKey, true);
    steps.start?.();
  });
  marker.on('drag', event => {
    pointer = (event as L.LeafletEvent & { originalEvent?: MouseEvent }).originalEvent;
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      steps.move(pointer);
    });
  });
  marker.on('dragend', () => {
    end();
    steps.drop(pointer);
    marker.setLatLng(origin);
    steps.reset();
  });
  marker.on('remove', () => {
    if (!dragging) return;
    end();
    steps.reset();
  });
}

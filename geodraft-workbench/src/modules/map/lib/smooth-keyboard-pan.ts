import type L from 'leaflet';

const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
};
const SEGMENT_SECONDS = 0.25;
const SPEED = 400; // Screen pixels per second, independent of OS key-repeat speed.

/** Use Leaflet's frame animation continuously; repeated keydown events never restart it. */
export function installSmoothKeyboardPan(map: L.Map) {
  const host = map.getContainer();
  const held = new Set<string>();
  let moving = false;
  let disposed = false;
  let pointerDown = false;
  let fast = false;

  function animate() {
    let x = 0, y = 0;
    for (const key of held) { x += ARROWS[key][0]; y += ARROWS[key][1]; }
    const length = Math.hypot(x, y);
    if (!length) return;
    const distance = SPEED * SEGMENT_SECONDS * (fast ? 3 : 1);
    moving = true;
    // Explicit animate:true also avoids Leaflet's instant reset for offsets larger than the viewport.
    map.panBy([x / length * distance, y / length * distance], {
      animate: true, duration: SEGMENT_SECONDS, easeLinearity: 1, noMoveStart: true,
    });
  }
  function endSegment() {
    if (!moving) return;
    moving = false;
    animate();
  }
  function halt() {
    const wasMoving = moving;
    moving = false;
    if (wasMoving) map.stop();
  }
  function stop() { held.clear(); halt(); }
  function keydown(event: KeyboardEvent) {
    if (disposed || document.hidden || !ARROWS[event.key]) return;
    if (event.altKey || event.ctrlKey || event.metaKey) { stop(); return; }
    const target = event.target;
    if (target !== host && target instanceof Element && target.closest(
      'input,textarea,select,button,a,[contenteditable],[role="dialog"],[role="slider"],[role="menu"],[role="listbox"]',
    )) return;
    event.preventDefault();
    event.stopPropagation(); // Keep Leaflet's default stepped arrow handler from also running.
    if (pointerDown) return;
    const changed = !held.has(event.key) || fast !== event.shiftKey;
    held.add(event.key);
    fast = event.shiftKey;
    if (changed) { halt(); animate(); }
  }
  function keyup(event: KeyboardEvent) {
    if (!held.delete(event.key)) return;
    halt();
    animate();
  }
  function pointerStart() { pointerDown = true; stop(); }
  function pointerEnd() { pointerDown = false; }
  function visibility() { if (document.hidden) { pointerDown = false; stop(); } }
  function blur() { pointerDown = false; stop(); }

  host.addEventListener('keydown', keydown, true);
  host.addEventListener('pointerdown', pointerStart, true);
  host.addEventListener('wheel', stop, { passive: true });
  host.addEventListener('focusout', stop);
  window.addEventListener('keyup', keyup);
  window.addEventListener('pointerup', pointerEnd);
  window.addEventListener('pointercancel', blur);
  window.addEventListener('blur', blur);
  document.addEventListener('visibilitychange', visibility);
  map.on('moveend', endSegment);
  map.on('zoomstart', stop);
  return () => {
    disposed = true;
    map.off('moveend', endSegment);
    map.off('zoomstart', stop);
    stop();
    host.removeEventListener('keydown', keydown, { capture: true });
    host.removeEventListener('pointerdown', pointerStart, { capture: true });
    host.removeEventListener('wheel', stop);
    host.removeEventListener('focusout', stop);
    window.removeEventListener('keyup', keyup);
    window.removeEventListener('pointerup', pointerEnd);
    window.removeEventListener('pointercancel', blur);
    window.removeEventListener('blur', blur);
    document.removeEventListener('visibilitychange', visibility);
  };
}

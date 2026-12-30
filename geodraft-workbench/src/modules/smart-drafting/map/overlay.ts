import type L from 'leaflet';

/** Leaflet's zoom animation, so the overlay moves together with the map and does not jump when it ends. */
const ZOOM_TRANSITION = 'transform 0.25s cubic-bezier(0, 0, 0.25, 1)';

/** A canvas over the whole map that takes no clicks. It is drawn again when the map moves, or when asked to. */
export class CanvasOverlay {
  readonly canvas = document.createElement('canvas');
  private frame = 0;

  constructor(private readonly map: L.Map, zIndex: number, private readonly paint: (brush: CanvasRenderingContext2D) => void) {
    this.canvas.setAttribute('aria-hidden', 'true');
    Object.assign(this.canvas.style, { position: 'absolute', inset: '0', pointerEvents: 'none', zIndex: String(zIndex), transformOrigin: '0 0' });
    map.getContainer().appendChild(this.canvas);
    map.on('move resize zoomend viewreset', this.draw).on('zoomanim', this.animate);
    this.request();
  }

  /** Draw in the next frame. Several requests in one frame draw once. */
  request = () => { this.frame ||= requestAnimationFrame(this.draw); };

  draw = () => {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    const { x, y } = this.map.getSize(), scale = window.devicePixelRatio || 1, width = Math.round(x * scale), height = Math.round(y * scale);
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
      // From the whole number of pixels, or the browser would stretch the picture a little and blur it.
      Object.assign(this.canvas.style, { width: `${width / scale}px`, height: `${height / scale}px` });
    }
    this.canvas.style.transition = '';
    this.canvas.style.transform = '';
    const brush = this.canvas.getContext('2d');
    if (!brush) return;
    brush.setTransform(scale, 0, 0, scale, 0, 0);
    brush.clearRect(0, 0, x, y);
    this.paint(brush);
  };

  private animate = (event: L.ZoomAnimEvent) => {
    const { map } = this, corner = map.project(map.containerPointToLatLng([0, 0]), event.zoom);
    const at = corner.subtract(map.project(event.center, event.zoom)).add(map.getSize().divideBy(2));
    this.canvas.style.transition = ZOOM_TRANSITION;
    this.canvas.style.transform = `translate(${at.x}px, ${at.y}px) scale(${map.getZoomScale(event.zoom)})`;
  };

  dispose() {
    cancelAnimationFrame(this.frame);
    this.map.off('move resize zoomend viewreset', this.draw).off('zoomanim', this.animate);
    this.canvas.remove();
  }
}

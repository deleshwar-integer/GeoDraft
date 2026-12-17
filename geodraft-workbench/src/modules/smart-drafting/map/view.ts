import type L from 'leaflet';
import type { LngLat } from '../../../shared/types/geo';
import type { WorkFrame } from '../core/geo/work-frame';
import type { Box } from '../core/geometry/element';
import { flatten, type Path } from '../core/geometry/path';
import type { Vec } from '../core/geometry/vec';

export type Pixel = [x: number, y: number];

/** Positions on the screen and in the work frame. All geometry stays in the work frame. Pixels are only for showing it. */
export class MapView {
  constructor(readonly map: L.Map, readonly frame: WorkFrame) {}

  fromLngLat([lng, lat]: LngLat): Pixel {
    const { x, y } = this.map.latLngToContainerPoint([lat, lng]);
    return [x, y];
  }

  toPixel = (p: Vec): Pixel => this.fromLngLat(this.frame.toLngLat(p));

  toWork([x, y]: Pixel): Vec {
    const { lng, lat } = this.map.containerPointToLatLng([x, y]);
    return this.frame.toLocal([lng, lat]);
  }

  /** Metres on the ground that one pixel covers at a place. */
  pixelSize([x, y]: Pixel): number {
    const a = this.toWork([x, y]), b = this.toWork([x + 100, y]);
    return Math.hypot(a[0] - b[0], a[1] - b[1]) / 100;
  }

  size(): Pixel {
    const { x, y } = this.map.getSize();
    return [x, y];
  }

  /** The visible area. The frame can be turned against the screen, so this is the box around its corners. */
  area(): Box {
    const [width, height] = this.size(), corners = ([[0, 0], [width, 0], [width, height], [0, height]] as Pixel[]).map(p => this.toWork(p));
    return {
      minX: Math.min(...corners.map(p => p[0])), minY: Math.min(...corners.map(p => p[1])), maxX: Math.max(...corners.map(p => p[0])), maxY: Math.max(...corners.map(p => p[1])),
    };
  }

  /** A path as screen positions. Curves are cut fine enough to look round at this zoom. */
  trace(path: Path, pixel: number): Pixel[] {
    return flatten(path, Math.max(0.002, pixel / 4)).map(this.toPixel);
  }

  fit({ minX, minY, maxX, maxY }: Box) {
    const corners = ([[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY]] as Vec[]).map(p => this.frame.toLngLat(p)).map(([lng, lat]): [number, number] => [lat, lng]);
    this.map.fitBounds(corners, { padding: [40, 40], maxZoom: 23 });
  }
}

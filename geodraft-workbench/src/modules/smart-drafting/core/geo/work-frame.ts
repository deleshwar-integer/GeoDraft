import type { LngLat } from '../../../../shared/types/geo';
import type { Vec } from '../geometry/vec';

const A = 6_378_137;
const F = 1 / 298.257223563;
const RAD = Math.PI / 180;

const n = F / (2 - F);
const n2 = n * n, n3 = n2 * n, n4 = n3 * n;
const RECTIFYING = A / (1 + n) * (1 + n2 / 4 + n4 / 64);
const ECC = 2 * Math.sqrt(n) / (1 + n);

// Krüger series, good to well under a millimetre across a UTM-sized zone.
const ALPHA = [n / 2 - 2 * n2 / 3 + 5 * n3 / 16 + 41 * n4 / 180, 13 * n2 / 48 - 3 * n3 / 5 + 557 * n4 / 1440,
  61 * n3 / 240 - 103 * n4 / 140, 49561 * n4 / 161280];
const BETA = [n / 2 - 2 * n2 / 3 + 37 * n3 / 96 - n4 / 360, n2 / 48 + n3 / 15 - 437 * n4 / 1440,
  17 * n3 / 480 - 37 * n4 / 840, 4397 * n4 / 161280];
const DELTA = [2 * n - 2 * n2 / 3 - 2 * n3 + 116 * n4 / 45, 7 * n2 / 3 - 8 * n3 / 5 - 227 * n4 / 45,
  56 * n3 / 15 - 136 * n4 / 35, 4279 * n4 / 630];

function forward(lng: number, lat: number, lng0: number): Vec {
  const sin = Math.sin(lat * RAD);
  const t = Math.sinh(Math.atanh(sin) - ECC * Math.atanh(ECC * sin));
  const dl = (lng - lng0) * RAD;
  const xi = Math.atan2(t, Math.cos(dl));
  const eta = Math.atanh(Math.sin(dl) / Math.hypot(1, t));
  let e = eta, north = xi;
  ALPHA.forEach((a, i) => {
    const k = 2 * (i + 1);
    e += a * Math.cos(k * xi) * Math.sinh(k * eta);
    north += a * Math.sin(k * xi) * Math.cosh(k * eta);
  });
  return [RECTIFYING * e, RECTIFYING * north];
}

function inverse(east: number, north: number, lng0: number): LngLat {
  const xi = north / RECTIFYING, eta = east / RECTIFYING;
  let x = xi, e = eta;
  BETA.forEach((b, i) => {
    const k = 2 * (i + 1);
    x -= b * Math.sin(k * xi) * Math.cosh(k * eta);
    e -= b * Math.cos(k * xi) * Math.sinh(k * eta);
  });
  const chi = Math.asin(Math.sin(x) / Math.cosh(e));
  let phi = chi;
  DELTA.forEach((d, i) => { phi += d * Math.sin(2 * (i + 1) * chi); });
  return [lng0 + Math.atan2(Math.sinh(e), Math.cos(x)) / RAD, phi / RAD];
}

/**
 * The plane every edit and measurement happens in: metres on the WGS84 ellipsoid, transverse Mercator with scale 1 at
 * the origin. Within 5 km of the origin a distance is true to better than one part in a million.
 * The axes can be turned to the drawing grid, so Ortho and typed offsets follow the DXF's X and Y.
 */
export interface WorkFrame {
  origin: LngLat;
  /** Angle from true east to the drawing's +X axis at the origin, counter-clockwise, in radians. */
  gridAngle: number;
  toLocal(point: LngLat): Vec;
  toLngLat(point: Vec): LngLat;
}

export function workFrame(origin: LngLat, gridAngle = 0): WorkFrame {
  const [, north0] = forward(origin[0], origin[1], origin[0]);
  const cos = Math.cos(gridAngle), sin = Math.sin(gridAngle);
  return {
    origin, gridAngle,
    toLocal([lng, lat]) {
      const [e, north] = forward(lng, lat, origin[0]);
      const y = north - north0;
      return [e * cos + y * sin, y * cos - e * sin];
    },
    toLngLat([x, y]) {
      return inverse(x * cos - y * sin, x * sin + y * cos + north0, origin[0]);
    },
  };
}

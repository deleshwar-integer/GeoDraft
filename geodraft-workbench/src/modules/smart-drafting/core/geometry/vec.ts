/** A position or direction in the work frame, in metres. */
export type Vec = [x: number, y: number];

export const TAU = 2 * Math.PI;
export const add = (a: Vec, b: Vec): Vec => [a[0] + b[0], a[1] + b[1]];
export const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1]];
export const mul = (a: Vec, k: number): Vec => [a[0] * k, a[1] * k];
export const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1];
export const cross = (a: Vec, b: Vec) => a[0] * b[1] - a[1] * b[0];
export const len = (a: Vec) => Math.hypot(a[0], a[1]);
export const dist = (a: Vec, b: Vec) => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const lerp = (a: Vec, b: Vec, t: number): Vec => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
export const perp = (a: Vec): Vec => [-a[1], a[0]];
export const angleOf = (a: Vec) => Math.atan2(a[1], a[0]);
export const polar = (angle: number, length = 1): Vec => [Math.cos(angle) * length, Math.sin(angle) * length];
/** An angle in [0, 2π). */
export const positive = (angle: number) => (angle % TAU + TAU) % TAU;
/** An angle in (-π, π]. */
export const signed = (angle: number) => { const a = positive(angle); return a > Math.PI ? a - TAU : a; };

/** Unit vector, or null for a zero-length one. */
export function unit(a: Vec): Vec | null {
  const length = len(a);
  return length > 1e-12 ? [a[0] / length, a[1] / length] : null;
}

export function rotate(p: Vec, about: Vec, angle: number): Vec {
  const [x, y] = sub(p, about), cos = Math.cos(angle), sin = Math.sin(angle);
  return [about[0] + x * cos - y * sin, about[1] + x * sin + y * cos];
}

export function mirror(p: Vec, a: Vec, b: Vec): Vec {
  const d = sub(b, a), t = dot(sub(p, a), d) / dot(d, d);
  return sub(mul(add(a, mul(d, t)), 2), p);
}

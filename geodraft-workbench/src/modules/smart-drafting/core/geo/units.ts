/** DXF drawing units the engine can export, with their exact length in metres. */
export const UNITS = {
  metre: { metres: 1, symbol: 'm', name: 'Metres' },
  foot: { metres: 0.3048, symbol: 'ft', name: 'International feet' },
  'US survey foot': { metres: 1200 / 3937, symbol: 'ftUS', name: 'US survey feet' },
} as const;
export type DrawingUnit = keyof typeof UNITS;

export const isDrawingUnit = (value: unknown): value is DrawingUnit => typeof value === 'string' && value in UNITS;
export const toMetres = (value: number, unit: DrawingUnit) => value * UNITS[unit].metres;
export const fromMetres = (metres: number, unit: DrawingUnit) => metres / UNITS[unit].metres;

export function formatLength(metres: number, unit: DrawingUnit, digits = unit === 'metre' ? 3 : 2) {
  return `${fromMetres(metres, unit).toFixed(digits)} ${UNITS[unit].symbol}`;
}

/** The engine writes lengths in metres. Show them in the unit of the drawing, so every number on the screen compares. */
export const lengthsInUnit = (text: string, unit: DrawingUnit) =>
  unit === 'metre' ? text : text.replace(/\b(\d+(?:\.\d+)?) m\b/g, (_, metres: string) => formatLength(Number(metres), unit));

export function formatArea(squareMetres: number, unit: DrawingUnit, digits = 1) {
  return `${(squareMetres / UNITS[unit].metres ** 2).toFixed(digits)} sq ${UNITS[unit].symbol}`;
}

/** A direction as AutoCAD shows it: degrees counter-clockwise from the drawing's +X axis. */
export function formatAngle(radians: number) {
  const degrees = (radians * 180 / Math.PI % 360 + 360) % 360;
  return `${(degrees > 359.995 ? 0 : degrees).toFixed(2)}°`;
}

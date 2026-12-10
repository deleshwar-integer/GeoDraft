import type { CrsPreview, CrsResult } from '../api/cad-api';

/** The CAD coordinate system chosen by the engine from the project location. */
export const AUTO_CRS = 'auto';

/** The AutoCAD drawing units the engine knows, by the names it uses. */
export const DRAWING_UNITS = [
  { value: 'auto', label: 'Automatic from coordinate system' },
  { value: 'metre', label: 'Metres (m)' },
  { value: 'foot', label: 'International feet (ft)' },
  { value: 'US survey foot', label: 'US survey feet (ftUS)' },
] as const;

export type DrawingUnit = (typeof DRAWING_UNITS)[number]['value'];

export function isDrawingUnit(value: string): value is DrawingUnit {
  return DRAWING_UNITS.some(unit => unit.value === value);
}

/** A unit name from the engine or a field survey, or "auto" when it is none the engine's CAD export takes. */
export function asDrawingUnit(value: string): DrawingUnit {
  return isDrawingUnit(value) ? value : 'auto';
}

/** One line for a coordinate-system choice: code, AutoCAD's names, name, reference, unit, and a deprecation flag. */
export function crsLabel(result: CrsResult) {
  return [result.id, result.autocad_names.join(', '), result.name, result.reference, result.units, result.deprecated ? 'Deprecated' : '']
    .filter(Boolean)
    .join(' · ');
}

/** The preview as the lines the engineer reads: where the drawing lands, in which unit, and what to watch for. */
export function describePreview(preview: CrsPreview): string[] {
  const { selected, base_point: base, drawing } = preview;
  const name = selected.authority || selected.epsg ? `${selected.id} · ${selected.name}` : selected.name;
  return [
    `Source ${preview.source_crs} · boundary input ${preview.boundary_input_crs}`,
    `GIS coordinate system ${name}${preview.selection === 'automatic' ? ' (automatic)' : ''} · grid unit ${selected.units}`,
    `${base.label} · ${base.latitude.toFixed(8)}°, ${base.longitude.toFixed(8)}°${base.origin === 'boundary_reference' ? ' · derived from boundary' : ''}`,
    `WCS base point X ${base.drawing_x.toFixed(6)} · Y ${base.drawing_y.toFixed(6)}`,
    `Drawing unit ${drawing.unit} · INSUNITS ${drawing.insunits}`,
    `True north ${drawing.wcs_true_north_angle_deg_at_base.toFixed(6)}° counterclockwise from WCS +X`,
    ...preview.warnings,
  ];
}

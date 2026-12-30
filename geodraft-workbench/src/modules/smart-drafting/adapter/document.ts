import type { FeatureCollection } from 'geojson';
import { copyLines, EDITABLE_LAYERS, linesFromCollection, type DraftDocument, type DraftingObject, type EditableLayerId } from '../../../../shared/draft/draft-document';
import type { LngLat } from '../../../shared/types/geo';
import { DIMENSION_LAYER } from '../core/commands/inquire';
import { OUTLINE_LAYERS, type Drawing, type SourceLine } from '../core/drawing';
import { changedLines, type EditPlan } from '../core/rules/plan';
import { storedLine } from '../core/stored';

// The only place that knows how the editor stores a drawing. Road lines are in `lines`. Building outlines, the DA
// boundary and dimensions are in `drafting`, where an entry replaces the outline of the run with the same id.

export const isRoadLayer = (layer: string): layer is EditableLayerId => (EDITABLE_LAYERS as readonly string[]).includes(layer);
const isObjectLayer = (layer: string): layer is DraftingObject['layer'] => layer === DIMENSION_LAYER || OUTLINE_LAYERS.includes(layer);

const toPoints = (ring: number[][]) => ring.map(([lng, lat]): LngLat => [lng, lat]);

/** Outer rings, numbered the way the DXF export numbers them. A courtyard stays with its building. */
export function outlinesFromCollection(layer: string, collection: FeatureCollection): SourceLine[] {
  let number = 0;
  return collection.features.flatMap(({ geometry, properties }) => {
    const rings = geometry?.type === 'Polygon' ? [geometry.coordinates[0]] : geometry?.type === 'MultiPolygon' ? geometry.coordinates.map(part => part[0]) : [null];
    return rings.flatMap((ring): SourceLine[] => {
      const id = `${layer}:${++number}`;
      return ring && ring.length > 3 ? [{ id, layer, points: toPoints(ring), properties: properties ?? {} }] : [];
    });
  });
}

/** Everything that can be drafted: the road lines, then the outlines with edited ones in place, then new objects. */
export function drawingLines(doc: DraftDocument, outlines: readonly SourceLine[]): SourceLine[] {
  const objects = doc.drafting ?? {};
  return [
    ...doc.order.map((id): SourceLine => doc.lines[id]),
    ...outlines.filter(({ id }) => !Object.hasOwn(objects, id)),
    ...Object.values(objects).filter(item => !item.removed),
  ];
}

/** The lines as the run was extracted, for comparing. They are read from the run's own files and never change. */
export function originalLines(layers: Iterable<{ layer: string; data: FeatureCollection }>): Map<string, SourceLine> {
  const originals = new Map<string, SourceLine>();
  for (const { layer, data } of layers) {
    const lines: readonly SourceLine[] = isRoadLayer(layer) ? linesFromCollection(layer, data) : OUTLINE_LAYERS.includes(layer) ? outlinesFromCollection(layer, data) : [];
    for (const line of lines) originals.set(line.id, line);
  }
  return originals;
}

const PREFIX: Record<DraftingObject['layer'], string> = { engineering_buildings: 'building', boundary: 'outline', drafted_dimensions: 'dimension' };

/** Store a checked plan. Returns the new document and the ids of the lines it added. */
export function applyPlan(doc: DraftDocument, plan: EditPlan, drawing: Drawing): { doc: DraftDocument; added: string[] } {
  const lines = copyLines(doc.lines), objects = { ...doc.drafting }, added: string[] = [], gone = new Set<string>();
  let { nextId } = doc;
  for (const { before, layer, after, properties } of changedLines(drawing, plan)) {
    const id = before?.id ?? '';
    if (!after) {
      if (id in lines) { delete lines[id]; gone.add(id); }
      // An outline of the run is marked as removed. One that was drawn here simply goes.
      else if (isObjectLayer(layer)) {
        if (id.startsWith(`${layer}:`)) objects[id] = { id, layer, points: [...before!.source.points], properties: {}, removed: true };
        else delete objects[id];
      }
      continue;
    }
    const stored = storedLine(after, properties, drawing.frame);
    // An edit of the properties must not touch a coordinate, so the stored points are kept as they are.
    const points = before && after === before.path ? [...before.source.points] : stored.points;
    if (before && id in lines) lines[id] = { ...lines[id], points: after === before.path ? lines[id].points : points, properties: stored.properties };
    else if (before && isObjectLayer(layer)) objects[id] = { id, layer, points, properties: stored.properties };
    else if (!before && isRoadLayer(layer)) {
      const newId = `l${nextId++}`;
      lines[newId] = { id: newId, layer, points, properties: stored.properties, manual: true };
      added.push(newId);
    } else if (!before && isObjectLayer(layer)) {
      const prefix = PREFIX[layer], numbers = Object.keys(objects).map(key => key.startsWith(`${prefix}:`) ? Number(key.slice(prefix.length + 1)) : 0);
      const newId = `${prefix}:${Math.max(0, ...numbers) + 1}`;
      objects[newId] = { id: newId, layer, points, properties: stored.properties };
      added.push(newId);
    }
  }
  const kept = gone.size ? doc.order.filter(id => !gone.has(id)) : doc.order, roads = added.filter(id => id in lines);
  return {
    added,
    doc: { ...doc, lines, order: roads.length ? [...kept, ...roads] : kept, nextId, ...((doc.drafting || Object.keys(objects).length) && { drafting: objects }) },
  };
}

/** What the DXF export needs besides the road lines. */
export const draftedObjects = (doc: DraftDocument): DraftingObject[] => Object.values(doc.drafting ?? {});

const TAG_LIMIT = 200;

/** The name of an edit in the undo list and in the saved journal: the command, what it did, and how it was checked. */
export const editTag = (plan: EditPlan, checks: string) => `${plan.label} · ${plan.operation}${plan.source ? ` from ${plan.source}` : ''}, ${checks}`.slice(0, TAG_LIMIT);
export const tagLabel = (tag: string | undefined, operation: string) => tag?.split(' · ')[0] || operation.replace(/-/g, ' ');

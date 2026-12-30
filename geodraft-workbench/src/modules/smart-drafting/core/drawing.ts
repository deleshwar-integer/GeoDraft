import RBush, { type BBox } from 'rbush';
import type { LngLat } from '../../../shared/types/geo';
import type { WorkFrame } from './geo/work-frame';
import { elementBox, type Box } from './geometry/element';
import { centroid, closestOnPath, decodePath, pathNodes, type Path, type PathHit } from './geometry/path';
import { dist, type Vec } from './geometry/vec';

/** A line or outline as it is stored, in longitude and latitude. */
export interface SourceLine {
  id: string;
  layer: string;
  points: readonly LngLat[];
  properties: Readonly<Record<string, unknown>>;
}

/** A stored line together with its geometry in the work frame. */
export interface Entity {
  id: string;
  layer: string;
  path: Path;
  properties: Readonly<Record<string, unknown>>;
  source: SourceLine;
}

export interface Pick extends PathHit {
  entity: Entity;
}

interface Entry extends BBox {
  id: string;
  el: number;
}

function centresOfPath(id: string, path: Path): Entry[] {
  const entry = ([x, y]: Vec, el: number): Entry => ({ id, el, minX: x, minY: y, maxX: x, maxY: y });
  const middle = path.closed ? centroid(path) : null;
  return [...path.els.flatMap((el, i) => el.kind === 'arc' ? [entry(el.c, i)] : []), ...(middle ? [entry(middle, -1)] : [])];
}

/** Layers whose lines are closed outlines. Opening one would leave a building or the DA without an area. */
export const OUTLINE_LAYERS: readonly string[] = ['engineering_buildings', 'boundary'];

/** Property that lists the coordinates of locked vertices. Coordinates stay valid when vertices are added or removed. */
export const LOCKED_VERTICES = 'locked_vertices';

/** The current lines in the work frame, with an index for finding what is near a place. */
export class Drawing {
  private readonly entities = new Map<string, Entity>();
  private readonly entries = new Map<string, Entry[]>();
  private readonly tree = new RBush<Entry>();
  /** Centres of arcs and closed outlines, which can be far from the line itself. */
  private readonly centres = new RBush<Entry>();
  private readonly centresOf = new Map<string, Entry[]>();
  /** Grows with every change, so results can tell which drawing they were made on. */
  revision = 0;

  constructor(readonly frame: WorkFrame, lines: Iterable<SourceLine> = []) {
    this.update(lines);
  }

  /** Take over the stored lines. Only lines that changed are read again. */
  update(lines: Iterable<SourceLine>) {
    const seen = new Set<string>();
    const added: Entry[] = [], addedCentres: Entry[] = [];
    let changed = false;
    for (const source of lines) {
      seen.add(source.id);
      const known = this.entities.get(source.id);
      if (known && (known.source === source || (known.source.points === source.points && known.source.properties === source.properties
        && known.layer === source.layer))) continue;
      changed = true;
      this.drop(source.id);
      const path = decodePath(source.points, source.properties, this.frame);
      if (!path.els.length) continue;
      const entries = path.els.map((el, index): Entry => ({ ...elementBox(el), id: source.id, el: index }));
      this.entities.set(source.id, { id: source.id, layer: source.layer, path, properties: source.properties, source });
      this.entries.set(source.id, entries);
      for (const entry of entries) added.push(entry);
      const centres = centresOfPath(source.id, path);
      if (centres.length) this.centresOf.set(source.id, centres);
      addedCentres.push(...centres);
    }
    for (const id of [...this.entities.keys()]) {
      if (seen.has(id)) continue;
      changed = true;
      this.drop(id);
    }
    this.tree.load(added);
    this.centres.load(addedCentres);
    if (changed) this.revision++;
  }

  private drop(id: string) {
    this.entries.get(id)?.forEach(entry => this.tree.remove(entry));
    this.entries.delete(id);
    this.centresOf.get(id)?.forEach(entry => this.centres.remove(entry));
    this.centresOf.delete(id);
    this.entities.delete(id);
  }

  get(id: string) {
    return this.entities.get(id);
  }

  all(): IterableIterator<Entity> {
    return this.entities.values();
  }

  /** Elements whose box touches the given box, in a fixed order. */
  elementsIn(box: Box): { entity: Entity; el: number }[] {
    return this.tree.search(box).map(({ id, el }) => ({ entity: this.entities.get(id)!, el }))
      .sort((a, b) => a.entity.id < b.entity.id ? -1 : a.entity.id > b.entity.id ? 1 : a.el - b.el);
  }

  /** Arc centres and outline centres in a box. `el` is the arc's place in the line, or -1 for the whole outline. */
  centresIn(box: Box): { entity: Entity; el: number; p: Vec }[] {
    return this.centres.search(box).map(({ id, el, minX, minY }) => ({ entity: this.entities.get(id)!, el, p: [minX, minY] as Vec }));
  }

  entitiesIn(box: Box): Entity[] {
    return [...new Set(this.elementsIn(box).map(({ entity }) => entity))];
  }

  /** The closest line within `reach` metres that passes the filter. */
  pick(p: Vec, reach: number, accept: (entity: Entity) => boolean = () => true): Pick | null {
    let best: Pick | null = null;
    for (const entity of this.entitiesIn(around(p, reach))) {
      if (!accept(entity)) continue;
      const hit = closestOnPath(entity.path, p);
      if (hit && hit.distance <= reach && (!best || hit.distance < best.distance - 1e-9)) best = { ...hit, entity };
    }
    return best;
  }

  bounds(ids?: Iterable<string>): Box | null {
    const entries = ids ? [...ids].flatMap(id => this.entries.get(id) ?? []) : this.tree.all();
    return entries.length ? unionBox(entries) : null;
  }
}

export const around = ([x, y]: Vec, reach: number): Box => ({ minX: x - reach, minY: y - reach, maxX: x + reach, maxY: y + reach });

export const unionBox = (boxes: readonly Box[]): Box => boxes.reduce((a, b) => ({
  minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY), maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY),
}), { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity });

export const pathBox = (path: Path) => unionBox(path.els.map(elementBox));

/** Coordinates of this line's locked vertices. */
export function lockedCoordinates(properties: Readonly<Record<string, unknown>>): LngLat[] {
  const list = properties[LOCKED_VERTICES];
  return Array.isArray(list) ? list.filter((item): item is LngLat => Array.isArray(item) && item.length === 2 && item.every(Number.isFinite)) : [];
}

/** Indexes of the locked vertices of a line. */
export function lockedNodes({ path, properties }: { path: Path; properties: Entity['properties'] }): Set<number> {
  const locked = lockedCoordinates(properties);
  if (!locked.length) return new Set();
  return new Set(pathNodes(path).flatMap((n, i) => locked.some(([lng, lat]) => n.ll?.[0] === lng && n.ll[1] === lat) ? [i] : []));
}

/** The vertex within `reach` metres of a position, nearest first. */
export function nearestNode(path: Path, p: Vec, reach = Infinity): number | null {
  let best: number | null = null, distance = reach;
  pathNodes(path).forEach((n, i) => {
    const size = dist(n.p, p);
    if (size < distance) { best = i; distance = size; }
  });
  return best;
}

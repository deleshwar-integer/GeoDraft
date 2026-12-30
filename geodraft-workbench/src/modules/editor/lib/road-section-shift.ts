import { localFrame, type Point2 } from '../../../shared/lib/geo-math';
import type { LngLat } from '../../../shared/types/geo';
import { cleanJunctionTails } from './junction-cleanup';
import { addLine, setLinePoints } from './document-ops';
import type { EditorDocument, EditorLine } from './types';

const EPS = 0.02;
const MAX_EDGE_DISTANCE = 60;
const cross = (a: Point2, b: Point2) => a[0] * b[1] - a[1] * b[0];
const minus = (a: Point2, b: Point2): Point2 => [a[0] - b[0], a[1] - b[1]];
const dot = (a: Point2, b: Point2) => a[0] * b[0] + a[1] * b[1];
/** How far apart two edges can be and still bound each other's section. Covers the 1.5 m an edge may stop short of a junction. */
const NEIGHBOUR_REACH = 2;

interface Box { west: number; south: number; east: number; north: number }

function boxOf(points: readonly Point2[]): Box {
  const box = { west: Infinity, south: Infinity, east: -Infinity, north: -Infinity };
  for (const [x, y] of points) {
    box.west = Math.min(box.west, x);
    box.south = Math.min(box.south, y);
    box.east = Math.max(box.east, x);
    box.north = Math.max(box.north, y);
  }
  return box;
}

/** Rules out most of a drawing cheaply, before comparing two lines segment by segment. */
const canMeet = (a: Box, b: Box) => a.west - NEIGHBOUR_REACH <= b.east && b.west - NEIGHBOUR_REACH <= a.east
  && a.south - NEIGHBOUR_REACH <= b.north && b.south - NEIGHBOUR_REACH <= a.north;

const lerp = (a: Point2, b: Point2, t: number): Point2 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const EDGE_LAYERS = ['road_left_edges', 'road_right_edges', 'plat_boc_edges', 'plat_row_edges', 'plat_eoc_edges'];
const side = (line: EditorLine) => line.layer.startsWith('plat_');
const isAxis = (line: EditorLine) => line.layer === 'road_centerlines' || line.layer === 'plat_boc_centerlines';

function roadName(line: EditorLine) {
  const name = line.properties.road || line.properties.name;
  return typeof name === 'string' ? name.trim().toLowerCase() : '';
}

export function sameRoad(a: EditorLine, b: EditorLine) {
  if (a.id === b.id) return true;
  const id = a.properties.road_id;
  if (id && b.properties.road_id) return id === b.properties.road_id;
  const name = roadName(a);
  return Boolean(name && name === roadName(b));
}

function stationAxis(points: Point2[]) {
  const segments: { start: Point2; end: Point2; delta: Point2; size: number; station: number }[] = [];
  let length = 0;
  for (let i = 1; i < points.length; i++) {
    const start = points[i - 1];
    const end = points[i];
    const delta = minus(end, start);
    const size = Math.hypot(...delta);
    if (size < 1e-6) continue;
    segments.push({ start, end, delta, size, station: length });
    length += size;
  }

  function nearest(point: Point2, extendEnds = false) {
    let best = { distance: Infinity, station: 0, direction: [0, 0] as Point2 };
    for (const segment of segments) {
      const { start, delta, size, station } = segment;
      const raw = dot(minus(point, start), delta) / size ** 2;
      const t = extendEnds && ((station === 0 && raw < 0) || (segment === segments.at(-1) && raw > 1))
        ? raw : Math.max(0, Math.min(1, raw));
      const distance = Math.hypot(...minus(point, lerp(start, segment.end, t)));
      if (distance < best.distance) best = { distance, station: station + t * size, direction: [delta[0] / size, delta[1] / size] };
    }
    return best;
  }

  function at(station: number) {
    const segment = segments.find(s => s.station + s.size >= station) ?? segments.at(-1)!;
    return lerp(segment.start, segment.end, (station - segment.station) / segment.size);
  }

  return { segments, length, nearest, at };
}

function mergeConnectedAxes(seed: EditorLine, available: EditorLine[], project: (point: LngLat) => Point2) {
  const points = seed.points.map(project);
  const remaining = available.filter(line => line.id !== seed.id).map(line => line.points.map(project));
  for (const reverse of [false, true]) {
    if (reverse) points.reverse();
    while (points.length > 1) {
      const end = points.at(-1)!;
      const incoming = minus(end, points.at(-2)!);
      const matches = remaining.flatMap((path, index) => [path, [...path].reverse()].flatMap(direction => {
        if (direction.length < 2 || Math.hypot(...minus(end, direction[0])) > 1.25) return [];
        const outgoing = minus(direction[1], direction[0]);
        return dot(incoming, outgoing) > 0.9 * Math.hypot(...incoming) * Math.hypot(...outgoing)
          ? [{ index, direction }] : [];
      }));
      if (matches.length !== 1) break;
      const { index, direction } = matches[0];
      points.push(...direction.slice(Math.hypot(...minus(end, direction[0])) < EPS ? 1 : 0));
      remaining.splice(index, 1);
    }
    if (reverse) points.reverse();
  }
  return points;
}

function sameLevel(a: EditorLine, b: EditorLine) {
  const left = a.properties.level;
  const right = b.properties.level;
  return left == null || right == null || String(left) === String(right);
}

function bocBoundaries(axis: ReturnType<typeof stationAxis>, selected: EditorLine, lines: EditorLine[],
  project: (point: LngLat) => Point2) {
  const edges = lines.filter(line => line.layer === 'plat_boc_edges' && sameLevel(selected, line));
  const own = edges.filter(line => sameRoad(selected, line)).map(line => line.points.map(project))
    .map(points => ({ edge: stationAxis(points), box: boxOf(points) }));
  const others = edges.filter(line => !sameRoad(selected, line)).map(line => line.points.map(project))
    .map(points => ({ points, box: boxOf(points) }));
  const bounds: number[] = [];
  function add(point: Point2) {
    const hit = axis.nearest(point);
    if (hit.distance < MAX_EDGE_DISTANCE) bounds.push(hit.station);
  }
  for (const { edge, box } of own) {
    for (let i = 1; i < edge.segments.length; i++) {
      const { station, start } = edge.segments[i];
      if (station < 1 || edge.length - station < 1) continue;
      const before = minus(start, edge.at(Math.max(0, station - 3)));
      const after = minus(edge.at(Math.min(edge.length, station + 3)), start);
      if (dot(before, after) < 0.90 * Math.hypot(...before) * Math.hypot(...after)) add(start);
    }
    for (const { points, box: other } of others) {
      if (!canMeet(box, other)) continue;
      intersections(edge, points).forEach(station => add(edge.at(station)));
      for (const point of [points[0], points.at(-1)!]) {
        const hit = edge.nearest(point);
        const neighbor = point === points[0] ? points[1] : points.at(-2)!;
        const direction = minus(neighbor, point);
        if (hit.distance <= 1.5 && Math.abs(cross(hit.direction, direction)) > 0.35 * Math.hypot(...direction)) {
          add(edge.at(hit.station));
        }
      }
    }
  }
  // Inside a junction, both curb edges can report the same crossing a few metres apart.
  const clusters: number[][] = [];
  for (const station of bounds.sort((a, b) => a - b)) {
    const current = clusters.at(-1);
    if (current && station - current[0] <= 6) current.push(station);
    else clusters.push([station]);
  }
  return clusters.map(group => (group[0] + group.at(-1)!) / 2);
}

function intersections(axis: ReturnType<typeof stationAxis>, other: Point2[]) {
  const stations: number[] = [];
  for (const segment of axis.segments) {
    for (let i = 1; i < other.length; i++) {
      const delta = minus(other[i], other[i - 1]);
      const det = cross(segment.delta, delta);
      if (Math.abs(det) <= 0.2 * segment.size * Math.hypot(...delta)) continue;
      const offset = minus(other[i - 1], segment.start);
      const t = cross(offset, delta) / det;
      const u = cross(offset, segment.delta) / det;
      if (t >= -1e-8 && t <= 1 + 1e-8 && u >= -1e-8 && u <= 1 + 1e-8) {
        stations.push(segment.station + Math.max(0, Math.min(1, t)) * segment.size);
      }
    }
  }
  return stations;
}

interface SectionPiece {
  points: LngLat[];
  moving: boolean;
}

function partition(points: LngLat[], stations: number[], from: number, to: number) {
  const result: SectionPiece[] = [];
  let current: SectionPiece | undefined;
  for (let i = 1; i < points.length; i++) {
    const s0 = stations[i - 1];
    const s1 = stations[i];
    const delta = s1 - s0;
    const cuts = [0, ...[from, to].map(bound => (bound - s0) / delta)
      .filter(t => t > 1e-8 && t < 1 - 1e-8).sort((a, b) => a - b), 1];
    for (let k = 1; k < cuts.length; k++) {
      const a = cuts[k - 1];
      const b = cuts[k];
      const station = s0 + delta * (a + b) / 2;
      const alongBoundary = Math.abs(delta) < EPS && Math.min(Math.abs(station - from), Math.abs(station - to)) < EPS;
      const moving = !alongBoundary && station >= from - 1e-7 && station <= to + 1e-7;
      const start = a === 0 ? points[i - 1] : lerp(points[i - 1], points[i], a);
      const end = b === 1 ? points[i] : lerp(points[i - 1], points[i], b);
      if (!current || current.moving !== moving) {
        current = { moving, points: [start] };
        result.push(current);
      }
      current.points.push(end);
    }
  }
  return result;
}

export function prepareRoadShift(doc: EditorDocument, selectedId: string, click: LngLat) {
  const selected = doc.lines[selectedId];
  if (!selected || (!isAxis(selected) && !EDGE_LAYERS.includes(selected.layer))) return null;
  const frame = localFrame(click);
  const lines = doc.order.map(id => doc.lines[id]);
  const axes = lines.filter(isAxis);
  const linked = axes.filter(line => sameRoad(selected, line));
  const preferred = linked.filter(line => side(line) === side(selected));
  const candidates = preferred.length ? preferred : linked;
  const options = candidates.map(line => ({
    line, axis: stationAxis(line.points.map(frame.toLocal)),
  })).map(option => ({ ...option, hit: option.axis.nearest([0, 0]) }))
    .filter(option => option.axis.length > EPS && option.hit.distance < MAX_EDGE_DISTANCE);
  options.sort((a, b) => a.hit.distance - b.hit.distance);
  const chosen = options[0];
  if (!chosen) return null;
  const axis = stationAxis(mergeConnectedAxes(chosen.line, candidates, frame.toLocal));
  const hit = axis.nearest([0, 0]);
  const axisBox = boxOf(axis.segments.flatMap(({ start, end }) => [start, end]));
  // Saved bulbs and generated ROW may be linked by construction IDs rather than a road-name property.
  const linkedIds = new Set(lines.filter(line => sameRoad(selected, line)).map(line => line.id));
  for (let pass = 0; pass < 2; pass++) for (const line of lines) {
    const sources = line.properties.source_line_ids;
    if ((Array.isArray(sources) && sources.some(id => typeof id === 'string' && linkedIds.has(id)))
      || (typeof line.properties.boc_source_id === 'string' && linkedIds.has(line.properties.boc_source_id))) linkedIds.add(line.id);
  }
  const boundaryLines=lines.map(line=>linkedIds.has(line.id)&&!sameRoad(selected,line)
    ? {...line,properties:{...line.properties,road:roadName(selected),road_id:selected.properties.road_id}}:line);
  const crossings = side(selected)
    ? bocBoundaries(axis, selected, boundaryLines, frame.toLocal)
    : axes.filter(line => !sameRoad(chosen.line, line) && sameLevel(chosen.line, line))
      .flatMap(line => {
        const points = line.points.map(frame.toLocal);
        return canMeet(axisBox, boxOf(points)) ? intersections(axis, points) : [];
      });

  const from = Math.max(0, ...crossings.filter(value => value < hit.station - EPS));
  const to = Math.min(axis.length, ...crossings.filter(value => value > hit.station + EPS));
  if ((!side(selected) && !crossings.length) || to - from < EPS || crossings.some(value => Math.abs(value - hit.station) <= EPS
    && value > EPS && value < axis.length - EPS)) return null;

  const pieces = lines.flatMap(line => {
    if ((!isAxis(line) && !EDGE_LAYERS.includes(line.layer)) || side(selected) !== side(line) || !linkedIds.has(line.id)) return [];
    const a = selected.properties.corridor_id;
    const b = line.properties.corridor_id;
    if (a && b && a !== b) return [];
    const located = line.points.map(point => axis.nearest(frame.toLocal(point), true));
    if (!located.some(position => position.distance < MAX_EDGE_DISTANCE)) return [];
    const parts = partition(line.points, located.map(position => position.station), from, to);
    return parts.some(part => part.moving) ? [{ line, parts }] : [];
  });
  if (!pieces.some(({ line }) => line.id === selectedId) || !pieces.some(({ line }) => isAxis(line))) return null;
  const mid = axis.at((from + to) / 2);
  const centerPieces = pieces.filter(({ line }) => isAxis(line)).flatMap(({ parts }) =>
    parts.filter(part => part.moving).map(part => stationAxis(part.points.map(frame.toLocal))));
  const nearest = centerPieces.filter(center => center.length > EPS).map(center => ({
    center, hit: center.nearest(mid),
  })).sort((a, b) => a.hit.distance - b.hit.distance)[0];
  if (!nearest) return null;
  const midpoint = frame.toLngLat(...nearest.center.at(nearest.hit.station));
  const bounds = [frame.toLngLat(...axis.at(from)), frame.toLngLat(...axis.at(to))];
  return { pieces, midpoint, bounds, junctions: Number(crossings.some(s => Math.abs(s - from) < EPS))
    + Number(crossings.some(s => Math.abs(s - to) < EPS)), frame };
}

export function shiftRoadSection(doc: EditorDocument, section: NonNullable<ReturnType<typeof prepareRoadShift>>, target: LngLat) {
  const { frame } = section;
  const delta = minus(frame.toLocal(target), frame.toLocal(section.midpoint));
  if (Math.hypot(...delta) < 0.005) return null;
  function move(point: LngLat) {
    const [x, y] = frame.toLocal(point);
    return frame.toLngLat(x + delta[0], y + delta[1]);
  }
  let next = doc;
  const selected: string[] = [];
  for (const { line, parts } of section.pieces) {
    const { properties } = line;
    const arcSamples = properties.corner_fit_arcs;
    const kept = parts.length > 1 ? parts.filter(part => part.moving || part.points.reduce((length, point, index) =>
      index ? length + Math.hypot(...minus(frame.toLocal(point), frame.toLocal(part.points[index - 1]))) : length, 0) > 0.25) : parts;
    kept.forEach((part, index) => {
      const points = part.moving ? part.points.map(move) : part.points;
      const props = part.moving && Array.isArray(arcSamples)
        ? { ...properties, corner_fit_arcs: arcSamples.map((arc: LngLat[]) => arc.map(move)),
          ...(Array.isArray(properties.shaped_curves) && { shaped_curves: properties.shaped_curves.map((curve: LngLat[]) => curve.map(move)) }) } : properties;
      if (index === 0) {
        next = setLinePoints(next, line.id, points);
        if (props !== properties) next.lines[line.id] = { ...next.lines[line.id], properties: props };
        if (part.moving) selected.push(line.id);
      } else {
        const added = addLine(next, { ...line, points, properties: props });
        next = added.doc;
        if (part.moving) selected.push(added.id);
      }
    });
  }
  const cleaned = cleanJunctionTails(next, selected.map(id => ({ id, points: next.lines[id].points })));
  return { doc: cleaned, selected: selected.filter(id => cleaned.lines[id]), move };
}

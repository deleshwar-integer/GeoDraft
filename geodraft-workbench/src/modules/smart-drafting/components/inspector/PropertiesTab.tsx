import { useMemo } from 'react';
import { Button, SectionLabel } from '../../../../shared/ui';
import { cn } from '../../../../shared/lib/cn';
import { useEditor } from '../../../editor';
import { tagLabel } from '../../adapter/document';
import { lockedNodes, type Entity } from '../../core/drawing';
import { formatArea, formatLength } from '../../core/geo/units';
import { decodePath, pathLength, pathNodes, signedArea } from '../../core/geometry/path';
import { displacement } from '../../core/rules/impact';
import { roadWidthAt } from '../../lib/measure';
import { useSession, useWorkspace } from '../../state/SmartDraftingProvider';
import { Facts } from '../fields';
import { layerName } from '../LayerTree';

const MAX_ROWS = 200;

/** Vertices with their coordinates. A click selects a vertex, so its grip and the vertex commands work on it. */
function VertexList({ entity }: { entity: Entity }) {
  const { workspace } = useWorkspace(), { selection } = useSession(), frame = workspace.drawingFrame(), nodes = pathNodes(entity.path), locked = lockedNodes(entity), chosen = selection.vertices.get(entity.id);
  return <div className="max-h-64 overflow-y-auto rounded-md border border-surface-200">
    <table className="w-full text-2xs tabular-nums">
      <thead className="sticky top-0 bg-surface-50 text-left text-surface-500"><tr><th className="px-2 py-1 font-medium">No.</th><th className="font-medium">{frame ? 'X' : 'Latitude'}</th><th className="font-medium">{frame ? 'Y' : 'Longitude'}</th></tr></thead>
      <tbody>{nodes.slice(0, MAX_ROWS).map((n, index) => {
        const xy = frame?.toDrawing(n.p), [lng, lat] = n.ll ?? workspace.drawing().frame.toLngLat(n.p), on = chosen?.has(index);
        return <tr key={index} tabIndex={0} aria-selected={on} onClick={() => workspace.session.select([entity.id], new Map([[entity.id, new Set([index])]]))}
          onKeyDown={event => { if (event.key === 'Enter') { event.stopPropagation(); workspace.session.select([entity.id], new Map([[entity.id, new Set([index])]])); } }}
          className={cn('cursor-pointer border-t border-surface-100 hover:bg-surface-50', on && 'bg-brand-50 font-semibold')}>
          <td className="px-2 py-0.5">{index + 1}{locked.has(index) && <span title="Locked"> 🔒</span>}</td>
          <td title={`${lat.toFixed(8)}, ${lng.toFixed(8)}`}>{xy ? xy[0].toFixed(3) : lat.toFixed(7)}</td><td>{xy ? xy[1].toFixed(3) : lng.toFixed(7)}</td>
        </tr>;
      })}</tbody>
    </table>
    {nodes.length > MAX_ROWS && <p className="px-2 py-1 text-2xs text-surface-500">The first {MAX_ROWS} of {nodes.length} vertices.</p>}
  </div>;
}

function OneLine({ entity }: { entity: Entity }) {
  const { workspace, revision } = useWorkspace(), { state: { past } } = useEditor(), unit = workspace.unit(), drawing = workspace.drawing(), { path, properties } = entity;
  const width = useMemo(() => roadWidthAt(drawing, entity, workspace.verifiedWidths()), [drawing, entity, workspace, revision]);
  const original = workspace.original().get(entity.id), moved = useMemo(() => original && original.points !== entity.source.points
    ? displacement(decodePath(original.points, original.properties, drawing.frame), path) : 0, [original, entity, drawing, path]);
  const radii = path.els.flatMap(el => el.kind === 'arc' ? [el.r] : []), length = (metres: number) => formatLength(metres, unit);
  const edits = past.filter(edit => edit.changes.some(change => ('featureId' in change && change.featureId === entity.id) || ('objectId' in change && change.objectId === entity.id)
    || ('feature' in change && change.feature.id === entity.id)));
  return <>
    <Facts rows={[
      ['Layer', layerName(entity.layer)],
      ['Road', String(properties.name ?? properties.road ?? '') || 'Not given'],
      ['Id', <span key="id" className="font-mono text-2xs">{entity.id}</span>],
      [path.closed ? 'Perimeter' : 'Length', length(pathLength(path))],
      path.closed && ['Area', formatArea(Math.abs(signedArea(path)), unit)],
      ['Vertices', `${pathNodes(path).length}${lockedNodes(entity).size ? `, ${lockedNodes(entity).size} locked` : ''}`],
      radii.length > 0 && ['Arc radius', radii.slice(0, 6).map(length).join(', ') + (radii.length > 6 ? `, and ${radii.length - 6} more` : '')],
      ['Origin', entity.id.startsWith('l') || !original ? 'Drawn here' : moved ? `Extracted, moved up to ${length(moved)}` : 'Extracted'],
    ]} />
    {width && <><SectionLabel>Road width here</SectionLabel><Facts rows={[
      [`${width.kind === 'modeled' ? 'Road' : width.kind} width`, width.widthM === null ? 'No clear reading here' : length(width.widthM)],
      ['Verified width', width.verifiedM === null ? 'None. This width was not measured.' : `${length(width.verifiedM)} (${width.source})`],
      width.widthM !== null && width.verifiedM !== null && ['Difference', length(width.widthM - width.verifiedM)],
      width.left !== null && width.right !== null && ['Left and right', `${length(width.left)} and ${length(width.right)}`],
    ]} /></>}
    <SectionLabel>Vertices</SectionLabel>
    <VertexList entity={entity} />
    {edits.length > 0 && <><SectionLabel>Edits in this session</SectionLabel>
      <ol className="grid gap-0.5 text-2xs text-surface-600">{edits.slice(-8).reverse().map(edit => <li key={edit.operationId}>{edit.tag ?? tagLabel(undefined, edit.operation)}</li>)}</ol></>}
  </>;
}

/** What is selected, in numbers. */
export function PropertiesTab() {
  const { workspace } = useWorkspace(), { selection } = useSession(), drawing = workspace.drawing();
  const entities = selection.ids.flatMap(id => drawing.get(id) ?? []);
  if (!entities.length) return <p className="text-sm text-surface-500">Click a line to select it. Drag left to right to select what is inside the window, or right to left to also take what it touches.</p>;
  const box = drawing.bounds(selection.ids);
  return <div className="grid gap-3">
    <div className="flex flex-wrap gap-1.5">
      <Button size="sm" variant="secondary" onClick={() => box && workspace.zoom(box)}>Zoom to it</Button>
      <Button size="sm" variant="secondary" onClick={() => workspace.analyze(selection.ids)}>Check it</Button>
      <Button size="sm" variant="secondary" onClick={() => workspace.session.clearSelection()}>Deselect</Button>
    </div>
    {entities.length === 1 ? <OneLine entity={entities[0]} /> : <Facts rows={[
      ['Selected', `${entities.length} lines`], ['Total length', formatLength(entities.reduce((total, { path }) => total + pathLength(path), 0), workspace.unit())],
      ...[...new Set(entities.map(item => item.layer))].map(layer => [layerName(layer), `${entities.filter(item => item.layer === layer).length}`] as const),
    ]} />}
  </div>;
}

import type L from 'leaflet';
import { describe, expect, it } from 'vitest';
import { snapGeometry } from './snap-vertex';
import { LineIndex } from './line-index';
import { addLine, emptyDocument } from './document-ops';
const map = {
  getZoom: () => 1,
  project: (p: [number,number] | {lat:number;lng:number}) => {
    const [y,x] = Array.isArray(p) ? p : [p.lat,p.lng];
    return {x,y:-y,distanceTo:(q:{x:number;y:number})=>Math.hypot(x-q.x,-y-q.y)};
  },
  unproject: ([x,y]:number[]) => ({lat:y === 0 ? 0 : -y,lng:x}),
} as unknown as L.Map;
const cursor = (x:number,y:number) => ({lng:x,lat:y}) as L.LatLng;
function fixture() {
  return addLine(emptyDocument(), {layer:'observed_road_edges',points:[[0,0],[100,0]],properties:{},manual:false});
}
describe('endpoint geometry snapping', () => {
  it('snaps to the middle of a segment when neither endpoint is near', () => {
    const {doc}=fixture();
    expect(snapGeometry(map,new LineIndex(),doc,new Set(['observed_road_edges']),cursor(50,5))).toEqual([50,0]);
  });
  it('uses exact endpoint coordinates when a vertex is close enough', () => {
    const {doc,id}=fixture();
    expect(snapGeometry(map,new LineIndex(),doc,new Set(['observed_road_edges']),cursor(2,3))).toBe(doc.lines[id].points[0]);
  });
  it('does not snap to itself, hidden geometry, or outside the radius', () => {
    const {doc,id}=fixture(),index=new LineIndex(),visible=new Set(['observed_road_edges']);
    expect(snapGeometry(map,index,doc,visible,cursor(50,5),new Set([id]))).toBeUndefined();
    expect(snapGeometry(map,index,doc,new Set(),cursor(50,5))).toBeUndefined();
    expect(snapGeometry(map,index,doc,visible,cursor(50,9))).toBeUndefined();
  });
});

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { clipSegments } from '../src/modules/viewport-clip/lib/clip-segments.ts';

const input = new Float64Array(400_000);
let state = 7643;
for (let i = 0; i < input.length; i++) {
  state = (Math.imul(1664525, state) + 1013904223) >>> 0;
  input[i] = state / 4294967296 * 4 - 2;
}
let workload = input;
let bounds = [-1, -1, 1, 1];
const roadFile = process.argv[2];
if (roadFile) {
  const data = JSON.parse(await readFile(roadFile, 'utf8'));
  const segments = [];
  let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
  for (const {geometry} of data.features) {
    const lines = geometry?.type === 'LineString' ? [geometry.coordinates]
      : geometry?.type === 'MultiLineString' ? geometry.coordinates : [];
    for (const line of lines) {
      for (const [x, y] of line) {
        west = Math.min(west, x);
        south = Math.min(south, y);
        east = Math.max(east, x);
        north = Math.max(north, y);
      }
      for (let i = 1; i < line.length; i++) {
        segments.push(line[i-1][0], line[i-1][1], line[i][0], line[i][1]);
      }
    }
  }
  if (!segments.length) throw new Error('The input has no road segments.');
  workload = new Float64Array(segments);
  const dx = (east - west) * 0.25, dy = (north - south) * 0.25;
  bounds = [west + dx, south + dy, east - dx, north - dy];
}
console.log(roadFile ? 'Saved run segments:' : 'Synthetic segments:', workload.length / 4);
assert.deepEqual([...clipSegments(new Float64Array([-2,1,4,1,-1,3,3,3,0,0,0,2]), 0,0,2,2)], [0,1,2,1,0,0,0,2]);
function bench(fn) {
  for (let i = 0; i < 10; i++) fn();
  return Array.from({length: 30}, () => {
    const start = performance.now();
    fn();
    return performance.now() - start;
  }).sort((a, b) => a - b)[15];
}
const { typeScriptStore, wasmStore } = await import('../src/modules/viewport-clip/lib/segment-store.ts');
const bytes = await readFile(new URL('../public/geometry/geometry.wasm', import.meta.url));
const script = typeScriptStore(), rust = await wasmStore(bytes);
script.load(workload);
rust.load(workload);
const expected = script.clip(bounds);
assert.deepEqual(rust.clip(bounds), expected);
console.log('Segments inside the view:', expected.length / 4);
const ts = bench(() => script.clip(bounds));
console.log('TypeScript, one view:', ts.toFixed(2), 'ms');
const wasm = bench(() => rust.clip(bounds));
console.log('Rust/WASM, one view:', wasm.toFixed(2), 'ms', '(TypeScript takes ' + (ts / wasm).toFixed(2) + 'x as long)');
console.log('Rust/WASM, loading the segments:', bench(() => rust.load(workload)).toFixed(2), 'ms, once per run');

import RBush, { type BBox } from 'rbush';
import type { LngLat } from '../../../shared/types/geo';
import type { EditorDocument } from './types';

/** A few lines of a document, in drawing order. A whole document fits too. */
export type LineSource = Pick<EditorDocument, 'lines' | 'order'>;

/** Segments per index entry. Short runs keep the box of a long diagonal line from covering half the drawing. */
const RUN_SEGMENTS = 16;

interface Run extends BBox {
  id: string;
}

interface IndexedLine {
  points: readonly LngLat[];
  runs: Run[];
  /** Position in the drawing order. */
  rank: number;
}

function runsOf(id: string, points: readonly LngLat[]): Run[] {
  const runs: Run[] = [];
  // Neighbouring runs share a vertex, so every segment lies inside one of them.
  for (let from = 0; from === 0 || from < points.length - 1; from += RUN_SEGMENTS) {
    const run: Run = { id, minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const [x, y] of points.slice(from, from + RUN_SEGMENTS + 1)) {
      run.minX = Math.min(run.minX, x);
      run.minY = Math.min(run.minY, y);
      run.maxX = Math.max(run.maxX, x);
      run.maxY = Math.max(run.maxY, y);
    }
    runs.push(run);
  }
  return runs;
}

/**
 * Finds the lines near a place without visiting the whole drawing. It narrows the search only: callers still measure
 * the exact distance on the lines it returns. Documents are immutable, so the index follows along by replacing the
 * entries of lines whose points changed since the last document it saw.
 */
export class LineIndex {
  private readonly tree = new RBush<Run>();
  private readonly indexed = new Map<string, IndexedLine>();
  private doc: EditorDocument | null = null;

  /** Lines with a vertex or segment that may touch the box, in longitude and latitude. */
  near(doc: EditorDocument, box: BBox): LineSource {
    this.follow(doc);
    const ids = new Set(this.tree.search(box).map(run => run.id));
    const order = [...ids].sort((a, b) => this.indexed.get(a)!.rank - this.indexed.get(b)!.rank);
    return { lines: doc.lines, order };
  }

  /** Catch up with a document. A search does this by itself; doing it beforehand keeps the search quick. */
  follow(doc: EditorDocument) {
    if (doc === this.doc) return;
    const changed = doc.order.filter(id => this.indexed.get(id)?.points !== doc.lines[id].points).length;
    // For another run, or an edit of much of the drawing, starting again is quicker than replacing entries one by one.
    if (changed * 4 > doc.order.length || this.indexed.size > doc.order.length * 2) {
      this.tree.clear();
      this.indexed.clear();
    }
    const added: Run[] = [];
    doc.order.forEach((id, rank) => {
      const { points } = doc.lines[id];
      const known = this.indexed.get(id);
      if (known?.points === points) {
        known.rank = rank;
        return;
      }
      known?.runs.forEach(run => this.tree.remove(run));
      const runs = runsOf(id, points);
      this.indexed.set(id, { points, runs, rank });
      for (const run of runs) added.push(run);
    });
    this.tree.load(added);
    if (this.indexed.size > doc.order.length) {
      for (const [id, { runs }] of this.indexed) {
        if (id in doc.lines) continue;
        runs.forEach(run => this.tree.remove(run));
        this.indexed.delete(id);
      }
    }
    this.doc = doc;
  }
}

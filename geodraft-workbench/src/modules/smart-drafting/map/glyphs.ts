import type { SnapKind } from '../core/snap/snap';
import type { Pixel } from './view';

type Brush = CanvasRenderingContext2D;

/** The AutoCAD marker of each snap, drawn around a position. `r` is half its size in pixels. */
export function drawSnapMarker(brush: Brush, kind: SnapKind, [x, y]: Pixel, r = 7) {
  const line = (...points: Pixel[]) => points.forEach(([dx, dy], i) => i ? brush.lineTo(x + dx * r, y + dy * r) : brush.moveTo(x + dx * r, y + dy * r));
  const circle = (radius = 1, dx = 0, dy = 0) => { brush.moveTo(x + dx * r + radius * r, y + dy * r); brush.arc(x + dx * r, y + dy * r, radius * r, 0, 2 * Math.PI); };
  const cross = () => { line([-1, -1], [1, 1]); line([1, -1], [-1, 1]); };
  const square = () => line([-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1], [1, -1]);
  brush.beginPath();
  switch (kind) {
    case 'END': square(); break;
    case 'MID': line([0, -1], [1, 0.9], [-1, 0.9], [0, -1], [1, 0.9]); break;
    case 'INT': cross(); break;
    case 'CEN': circle(); break;
    case 'GCEN': circle(); line([-0.5, 0], [0.5, 0]); line([0, -0.5], [0, 0.5]); break;
    case 'NOD': circle(0.8); cross(); break;
    case 'QUA': line([0, -1], [1, 0], [0, 1], [-1, 0], [0, -1], [1, 0]); break;
    case 'INS': line([-1, -1], [0.3, -1], [0.3, 0.3], [-1, 0.3], [-1, -1]); line([-0.3, -0.3], [1, -0.3], [1, 1], [-0.3, 1], [-0.3, -0.3]); break;
    case 'PER': line([-1, -1], [-1, 1], [1, 1]); line([-1, 0], [0, 0], [0, 1]); break;
    case 'TAN': circle(0.75, 0, 0.25); line([-1, -0.7], [1, -0.7]); break;
    case 'NEA': line([-1, -1], [1, -1], [-1, 1], [1, 1], [-1, -1]); break;
    case 'APP': square(); cross(); break;
    case 'EXT': line([-1, 0], [-0.5, 0]); line([-0.2, 0], [0.2, 0]); line([0.5, 0], [1, 0]); break;
    case 'PAR': line([-1, 0.8], [0.4, -0.8]); line([-0.4, 0.8], [1, -0.8]); break;
    case 'TRACK': line([-0.6, -0.6], [0.6, 0.6]); line([0.6, -0.6], [-0.6, 0.6]); break;
  }
  brush.stroke();
}

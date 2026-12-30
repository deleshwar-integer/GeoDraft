import { createLucideIcon, MousePointer2, Move, PencilLine, Scissors, type LucideIcon } from 'lucide-react';
import type { RoadToolName } from './road-tools';

// The tools are shown without their names, so each icon draws what its tool makes.
const LineIcon = createLucideIcon('road-line', [
  ['path', { d: 'M6.4 17.6 17.6 6.4', key: 'line' }], ['circle', { cx: 5, cy: 19, r: 2, key: 'a' }], ['circle', { cx: 19, cy: 5, r: 2, key: 'b' }],
]);
const ArcIcon = createLucideIcon('road-arc', [
  ['path', { d: 'M4.6 15.2a8 8 0 0 1 14.8 0', key: 'arc' }], ['circle', { cx: 4, cy: 17, r: 2, key: 'a' }], ['circle', { cx: 20, cy: 17, r: 2, key: 'b' }],
]);
const CulDeSacIcon = createLucideIcon('road-cul-de-sac', [['path', { d: 'M9.5 21v-6.5a6 6 0 1 1 5 0V21', key: 'bulb' }]]);
const CornerIcon = createLucideIcon('road-corner', [
  ['path', { d: 'M5 3v7a9 9 0 0 0 9 9h7', key: 'curve' }], ['path', { d: 'M5 16v3h3', key: 'corner' }],
]);
const BocToRowIcon = createLucideIcon('road-boc-to-row', [
  ['path', { d: 'M3 5h18', key: 'boc' }], ['path', { d: 'M3 20h3M10.5 20h3M18 20h3', key: 'row' }], ['path', { d: 'M12 8.5v7.5', key: 'way' }], ['path', { d: 'm9 13 3 3 3-3', key: 'tip' }],
]);

export const ROAD_TOOL_ICONS: Record<RoadToolName, LucideIcon> = {
  ROADSELECT: MousePointer2, ROADOUTLINE: PencilLine, ROADLINE: LineIcon, ROADARC: ArcIcon, ROADCUT: Scissors,
  ROADCULDESAC: CulDeSacIcon, ROADCORNER: CornerIcon, ROADBOCROW: BocToRowIcon, ROADSHIFT: Move,
};

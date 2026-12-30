import type { DrawMode, EditorTool } from './types';

/** The road editing tools as the administrator sees them. The names are the ones the settings are saved under. */
export const ROAD_TOOLS = [
  { name: 'ROADSELECT', label: 'Select', summary: 'Select a line and drag its points' },
  { name: 'ROADOUTLINE', label: 'Edit outline', summary: 'Redraw an existing edge along the curb' },
  { name: 'ROADLINE', label: 'Line', summary: 'Draw straight segments' },
  { name: 'ROADARC', label: 'Arc', summary: 'Draw an arc through three points' },
  { name: 'ROADCUT', label: 'Cut', summary: 'Remove the part of a line between two clicks' },
  { name: 'ROADCULDESAC', label: 'Cul-de-sac', summary: 'Fit a cul-de-sac bulb to two road edges' },
  { name: 'ROADCORNER', label: 'Corner Fit', summary: 'Fit a tangent arc between two road edges' },
  { name: 'ROADBOCROW', label: 'BOC to ROW', summary: 'Apply the BOC shape to ROW at a checked offset' },
  { name: 'ROADSHIFT', label: 'Shift road section', summary: 'Move the linked road edges and centerline together' },
] as const;

export type RoadToolName = typeof ROAD_TOOLS[number]['name'];

/** The road editing tool in use, or null for one that has no button of its own, such as copying a selected line. */
export function activeRoadTool(tool: EditorTool, drawMode: DrawMode): RoadToolName | null {
  switch (tool) {
    case 'select': return 'ROADSELECT';
    case 'trace-edge': return 'ROADOUTLINE';
    case 'draw': return drawMode === 'straight' ? 'ROADLINE' : drawMode === 'arc' ? 'ROADARC' : null;
    case 'cut': return 'ROADCUT';
    case 'cul-de-sac': return 'ROADCULDESAC';
    case 'corner': return 'ROADCORNER';
    case 'row-offset': return 'ROADBOCROW';
    case 'road-shift': return 'ROADSHIFT';
    case 'replica': return null;
  }
}

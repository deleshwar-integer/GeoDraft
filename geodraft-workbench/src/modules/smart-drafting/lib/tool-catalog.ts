import {
  Activity, AlignHorizontalJustifyStart, ArrowLeftRight, BetweenHorizontalStart, BookmarkPlus, Circle, CircleSlash2, Combine, Copy, CopyPlus, CornerUpRight, Crosshair, Eraser, FlipHorizontal2, FolderOpen, GitCompare, Grid2x2, Layers,
  Lock, Magnet, Merge, Minus, Move, Plus, Radius, Redo2, RefreshCw, RotateCw, Ruler, RulerDimensionLine, Save, Scaling, Scissors, Slash, Spline, Split, SquareDashed,
  Link2, StickyNote, StretchHorizontal, Tangent, Undo2, UnfoldHorizontal, Waves, ZoomIn, type LucideIcon,
} from 'lucide-react';
import { ALWAYS_ON, onByDefault } from '../../../../shared/settings/tool-access';
import { ROAD_TOOL_ICONS } from '../../editor/lib/road-tool-icons';
import { ROAD_TOOLS } from '../../editor/lib/road-tools';
import { COMMANDS, type CommandGroup } from '../core/commands/registry';
import { COMPARE_TOOL } from './tool-names';

const ICONS: Record<string, LucideIcon> = {
  MOVE: Move, COPY: Copy, ROTATE: RotateCw, SCALE: Scaling, MIRROR: FlipHorizontal2, ALIGN: AlignHorizontalJustifyStart, STRETCH: StretchHorizontal, OFFSET: BetweenHorizontalStart,
  TRIM: Scissors, EXTEND: UnfoldHorizontal, FILLET: Radius, CHAMFER: CornerUpRight, JOIN: Merge, BREAK: Split, PEDIT: Combine, ERASE: Eraser,
  ADDVERTEX: Plus, DELVERTEX: CircleSlash2, LOCKVERTEX: Lock, SEGARC: Tangent,
  VSNAP: Magnet, DEFORM: Waves, PAIRSHIFT: ArrowLeftRight, CURVEFIT: Slash, ANALYZE: Activity,
  DIST: Ruler, AREA: SquareDashed, ID: Crosshair, DIMALIGNED: RulerDimensionLine,
  ZOOM: ZoomIn, REGEN: RefreshCw, LAYER: Layers, UNDO: Undo2, REDO: Redo2, SAVE: Save, SAVEAS: CopyPlus, CHECKPOINT: BookmarkPlus, SECTION: Grid2x2, NOTE: StickyNote, XREF: Link2, OPEN: FolderOpen, [COMPARE_TOOL]: GitCompare,
  ...ROAD_TOOL_ICONS,
};
export const toolIcon = (name: string): LucideIcon => ICONS[name] ?? Minus;

export const COMMAND_GROUPS: readonly CommandGroup[] = ['Modify', 'Vertices', 'Correct', 'Measure', 'View'];
export const COMPARE_SUMMARY = 'Show the extracted lines under the edited ones';

export type ToolGroup = 'Draw' | CommandGroup;
export const TOOL_GROUPS: readonly ToolGroup[] = ['Draw', ...COMMAND_GROUPS];

export interface DraftingTool {
  /** What the setting is saved under. */
  name: string;
  /** What the administrator reads. */
  label: string;
  group: ToolGroup;
  summary: string;
  aliases: readonly string[];
  icon: LucideIcon;
  /** Cannot be switched off. */
  alwaysOn: boolean;
  onByDefault: boolean;
}

/** Every tool an administrator can see: the road editing tools, the commands, and Compare. */
export const DRAFTING_TOOLS: readonly DraftingTool[] = [
  ...ROAD_TOOLS.map(tool => ({ ...tool, group: 'Draw' as const, aliases: [] })),
  ...COMMANDS.map(({ name, group, summary, aliases }) => ({ name, label: name, group, summary, aliases })),
  { name: COMPARE_TOOL, label: COMPARE_TOOL, group: 'View' as const, summary: COMPARE_SUMMARY, aliases: [] },
].map(tool => ({ ...tool, icon: toolIcon(tool.name), alwaysOn: ALWAYS_ON.includes(tool.name), onByDefault: onByDefault(tool.name) }));

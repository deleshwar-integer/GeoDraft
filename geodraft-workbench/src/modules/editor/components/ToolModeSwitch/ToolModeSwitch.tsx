import { useRoadTool } from '../../hooks/useRoadTool';
import { ROAD_TOOL_ICONS } from '../../lib/road-tool-icons';
import { ROAD_TOOLS } from '../../lib/road-tools';
import { IconButton } from '../IconButton';

/** The road editing tools as a row of icons. */
export function ToolModeSwitch() {
  const { active, ready, choose } = useRoadTool();
  return <div role="group" aria-label="Edit tool" className="grid auto-cols-fr grid-flow-col">
    {ROAD_TOOLS.map(({ name, label }) => <IconButton key={name} label={label} icon={ROAD_TOOL_ICONS[name]}
      disabled={!ready} pressed={active === name} onClick={() => choose(name)} />)}
  </div>;
}

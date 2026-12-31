/** Drafting tools that stay on whatever is saved: without them an engineer could lose work, be unable to correct a mistake, or have no tool at all. */
export const ALWAYS_ON: readonly string[] = ['UNDO', 'REDO', 'SAVE', 'SAVEAS', 'CHECKPOINT', 'SECTION', 'NOTE', 'XREF', 'OPEN', 'ROADSELECT'];

/** Tools that are on until an administrator switches them off. Every other tool is off until it is switched on. */
const ON_BY_DEFAULT: readonly string[] = [
  'ROADOUTLINE', 'ROADLINE', 'ROADARC', 'ROADCUT', 'ROADCULDESAC', 'ROADCORNER', 'ROADBOCROW', 'ROADSHIFT',
  'FILLET', 'VSNAP', 'LAYER',
];

export const onByDefault = (tool: string) => ALWAYS_ON.includes(tool) || ON_BY_DEFAULT.includes(tool);

/** What an administrator chose, by tool name. A tool that is not listed has its default. */
export interface ToolAccessReply { tools: Record<string, boolean> }

/** Only the tools to change, so that two administrators do not overwrite each other. True switches a tool on. */
export interface ToolAccessRequest { changes: Record<string, boolean> }

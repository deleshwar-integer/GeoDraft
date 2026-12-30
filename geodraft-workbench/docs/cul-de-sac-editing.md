# Cul-de-sac edge editing

Select the outline. Green square anchors and automatically spaced black points appear together; there is no separate vertex-mode button.

Drag a square for a larger local adjustment. Drag a black point to reshape the smooth curve between its neighbouring square anchors. Square anchors stay fixed when a between-square point moves. These automatic points are display controls, not every sampled polyline vertex.

The display keeps at least 44 pixels between automatic detail points and other controls, with at most 16 black points in the current view. Zoom in for finer spacing; the underlying geometry is not simplified merely to reduce marker count. Zoom +, Zoom -, and Focus selected remain available.

## Before creating the bulb

After the first or second road-edge pick, choose Edit picked edges. The picked approaches get square and automatic point controls immediately. Choose Done editing edges to continue placing bulb points. Approach changes support Undo.

## Other editing choices

Curve adjustment opens the circle/radius preview. Use it for changing the global bulb dimensions rather than individual curb sections.

Redraw selected edge lets you replace a section by clicking along the visible curb, with existing start/end connections preserved. Finish applies one undoable change; Cancel leaves the drawing unchanged.

Smooth selected edge cleans existing bumps through the square controls. Local drags save on drop, and Ctrl+Z undoes them.

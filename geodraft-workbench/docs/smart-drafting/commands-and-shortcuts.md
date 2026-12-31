# Commands and shortcuts

The same list is in the workbench under Drafting settings, on the **Commands** and **Shortcuts** tabs. Aliases can be changed there on the **Aliases** tab.

## Commands

Lines and arcs are drawn with the road editing tools at the start of the toolbar above the map, not with a command.

By default only `FILLET`, `VSNAP`, `LAYER`, `UNDO`, `REDO`, `SAVE`, `SAVEAS`, `CHECKPOINT`, `SECTION`, `NOTE`, `XREF` and `OPEN` are on. An administrator switches the others on in the [Admin step](../../README.md#admin-settings).

Type a name or an alias over the map and press Enter or Space. Upper and lower case make no difference. The capital letter of an option is the part you need to type, such as `R` for Radius.

### Dimensions

| Command | Alias | What it does | Input | Options |
| --- | --- | --- | --- | --- |
| `DIMALIGNED` | `DAL` | Draw a dimension along a line | Two points, then the dimension line position |  |

### Move and copy

| Command | Alias | What it does | Input | Options |
| --- | --- | --- | --- | --- |
| `MOVE` | `M` | Move lines | Objects, base point, second point |  |
| `COPY` | `CO`, `CP` | Copy lines | Objects, base point, points |  |
| `ROTATE` | `RO` | Turn lines about a point | Objects, base point, angle | Copy, Reference |
| `SCALE` | `SC` | Resize lines about a point | Objects, base point, factor | Copy, Reference |
| `MIRROR` | `MI` | Mirror lines | Objects, two points of the mirror line | Erase source: Yes, No |
| `ALIGN` | `AL` | Move and turn lines onto one or two given points | Objects, source and destination points | Scale: Yes, No |
| `STRETCH` | `S` | Move the vertices inside a window | Window, base point, second point |  |
| `OFFSET` | `O` | Draw a parallel line at a distance | Distance, object, side | Through, Layer |

### Cut, join and corners

| Command | Alias | What it does | Input | Options |
| --- | --- | --- | --- | --- |
| `TRIM` | `TR` | Cut lines back to other lines | Objects | cuTting edges, Undo |
| `EXTEND` | `EX` | Lengthen lines to meet other lines | Objects | Boundary edges, Undo |
| `FILLET` | `F` | Round a corner with a tangent arc | Radius, first object, second object | Radius, Trim, Polyline, Multiple |
| `CHAMFER` | `CHA` | Cut a corner off straight | Distances, first object, second object | Distance, Trim, Polyline, Multiple |
| `JOIN` | `J` | Join lines end to end | Objects, largest gap |  |
| `BREAK` | `BR` | Split a line or remove part of it | Object, second point | First point, Same point |
| `PEDIT` | `PE` | Close, join, simplify or densify a polyline | Object, option | Close or Open, Join, Simplify, Densify, sTraighten arcs, Reverse, eXit |
| `ERASE` | `E` | Remove lines | Objects |  |

### Vertices and segments

| Command | Alias | What it does | Input | Options |
| --- | --- | --- | --- | --- |
| `ADDVERTEX` | `AV` | Add a vertex on a line | Places on lines |  |
| `DELVERTEX` | `DV` | Delete vertices | Vertices |  |
| `LOCKVERTEX` | `LV` | Lock or unlock vertices | Vertices |  |
| `SEGARC` | `SA` | Bend a straight segment into an arc, or back | Segment, point on the arc | Straight |
| `VSNAP` | `VS` | Snap vertices to the nearest vertex, edge or reference within a set distance | Vertices, target | Vertex, Edge, Reference |
| `DEFORM` | `DF` | Move a vertex and ease its neighbours along | Vertex, new position | Influence, Falloff, Count, Anchor |

### Roads and checks

| Command | Alias | What it does | Input | Options |
| --- | --- | --- | --- | --- |
| `PAIRSHIFT` | `PS` | Move both road edges and the centreline together, keeping the width | Road, distance or two points | Range, Taper, Whole road |
| `CURVEFIT` | `CF` | Fit arcs to the vertices of a curve | First and last vertex |  |
| `ANALYZE` | `AN` | Find geometry problems and suggest corrections | Nothing. Uses the selection or the visible area |  |

### Measure and view

| Command | Alias | What it does | Input | Options |
| --- | --- | --- | --- | --- |
| `DIST` | `DI` | Measure distance and angle | Two points, or several | Multiple points |
| `AREA` | `AA` | Measure an area and its perimeter | Corners, or a closed outline | Object |
| `ID` |  | Show the coordinates of a point | Point |  |
| `ZOOM` | `Z` | Change the view | Window or option | All, Extents, Window, Object, Previous, In, oUt |
| `REGEN` | `RE` | Redraw the display | Nothing |  |
| `LAYER` | `LA` | Show or hide the list of layers | Nothing |  |

### Edits

| Command | Alias | What it does | Input | Options |
| --- | --- | --- | --- | --- |
| `UNDO` | `U` | Undo the last edit | Nothing |  |
| `REDO` |  | Redo the last undone edit | Nothing |  |
| `SAVE` |  | Save the edits | Nothing |  |
| `SAVEAS` |  | Save the drawing as a copy with another name | Nothing |  |
| `CHECKPOINT` |  | Keep the drawing as it is now, to come back to later | Nothing |  |
| `SECTION` |  | Divide the drawing into sections, and open, hide or lock them | Nothing |  |
| `NOTE` |  | Write a note about the drawing, a section or a place | Nothing |  |
| `XREF` | `XR` | Show other drawings underneath, read-only | Nothing |  |
| `OPEN` |  | Go to the list of projects and drawings | Nothing |  |

`FILLET` and `CHAMFER` trim both lines to the new corner. A line that goes on more than 20 ft past the corner, such as the main road at a T junction, stays whole, and only the other line is trimmed.

`VSNAP` takes the vertices inside a window, drawn in either direction, or the one vertex that is clicked.

A calculated change (a fillet, a paired shift, a fitted curve and similar) is shown first and waits for Yes. This can be switched off under Drafting settings, **Snaps**, "Ask before a calculated change is applied". Rules still apply then.

## Typing coordinates and lengths

| Input | Meaning |
| --- | --- |
| `1084512.5,1957230.1` | Absolute X,Y in the drawing's own units, as in the DXF |
| `@10,5` | 10 right and 5 up from the last point |
| `@25<90` | 25 at 90 degrees from the last point. Angles run counterclockwise from the X axis |
| `LL 42.4314, -87.9062` | Latitude, longitude in WGS84 |
| `25` while a point is asked | 25 in the direction of the cursor |
| `10`, `10ft`, `3.5m`, `40cm`, `5'6"` | A length. Without a unit it is in drawing units |

Absolute X,Y is refused when the mapping to the drawing coordinates of the run could not be verified. Latitude and longitude still work.

## The command line

It lies on the lower left of the map. Messages appear above it for 5 seconds, errors for 10. `F2` or the arrow in the command line shows everything said so far.

| Key | Effect |
| --- | --- |
| Enter or Space | Runs the command or confirms the value. With nothing typed it repeats the last command |
| Tab | Completes the command name |
| Up, Down | Chooses another suggestion, or brings back earlier input |
| Escape | Clears the text, then cancels the command, then clears the selection |

## Shortcuts

| Action | Key | Second key | Support | Note |
| --- | --- | --- | --- | --- |
| Command history | `F2` | `Alt+Shift+H` | Works |  |
| Object snap | `F3` | `Alt+Shift+S` | Shared with the browser | Browsers use F3 to find text. |
| Grid display | `F7` | `Alt+Shift+G` | Shared with the browser | Browsers use F7 for caret browsing. |
| Ortho | `F8` | `Alt+Shift+O` | Works |  |
| Grid snap | `F9` | `Alt+Shift+N` | Works |  |
| Polar tracking | `F10` | `Alt+Shift+P` | Shared with the browser | Some browsers use F10 for their menu. |
| Object snap tracking | `F11` | `Alt+Shift+T` | Shared with the browser | Browsers use F11 for full screen, and keep it while in full screen. |
| Dynamic input | `F12` | `Alt+Shift+D` | Shared with the browser | Browsers use F12 for developer tools. |
| Undo | `Ctrl+Z` |  | Works |  |
| Redo | `Ctrl+Y` | `Ctrl+Shift+Z` | Works |  |
| Save | `Ctrl+S` | `Alt+Shift+W` | Shared with the browser | Browsers use Ctrl+S to save the page. |
| Save as copy | `Ctrl+Shift+S` |  | Shared with the browser | Works on every step. |
| Projects and drawings | `Ctrl+O` |  | Shared with the browser | Works on every step. Browsers use Ctrl+O to open a file. |
| Show or hide the command line | `Ctrl+9` | `Alt+Shift+9` | Shared with the browser | Browsers use Ctrl+9 for the last tab. |
| Erase the selection | `Delete` |  | Works |  |
| Cancel | `Escape` |  | Works |  |
| Select all | `Ctrl+A` |  | Works |  |
| Compare with the original | `Alt+Shift+C` |  | Works |  |

"Shared with the browser" means that browsers use the key themselves. The page asks for it and usually gets it, but some browsers and modes keep it. The second key then does the same. The second keys can be changed under Drafting settings, **Shortcuts**.

### Not available

| Key | Why |
| --- | --- |
| `Ctrl+N`, `Ctrl+T`, `Ctrl+W` | The browser never passes these on. They open and close windows and tabs. |
| `F1` | Not used. The command reference is in the drafting settings. |
| `F4`, `F5`, `F6` | Not used. 3D snaps, isometric planes and dynamic UCS do not apply to 2D road drafting. |

Shortcuts never act while you type in a text field or while a dialog is open.

## Mouse

The Drafting step also has the road editing tools of the Edit step. They have the mouse, and Enter, Escape, Delete, Backspace, Ctrl+Z and Ctrl+Y, whenever no command is running, and work as they do there. Starting a command drops what such a tool had half finished. Using a road editing tool cancels the running command. The table below is for a running command.

| Action | Effect |
| --- | --- |
| Click | Picks a point or a line. Where a command asks for objects, a click on an empty place starts a selection window |
| Drag to the right | Window: selects what lies completely inside |
| Drag to the left | Crossing window: also selects what it touches |
| Shift + click on a line | Removes it from the selection |
| Right click | Same as Enter while a command is running |
| Shift + right click | Menu with one snap mode for the next point, and Mid between 2 points |
| Wheel, middle button | Zoom and pan |

## Snap modes

Endpoint, node, intersection, insertion point, midpoint, center, quadrant and geometric center go before perpendicular, tangent and apparent intersection. Those go before extension and parallel, and nearest comes last. Inside one group the closest place wins.

On at the start: endpoint, node, intersection, midpoint, center, extension and perpendicular.

Two distances are kept apart:

- **Snap distance on the screen** (12 px) decides what the cursor finds. It follows the zoom.
- **Longest correction on the ground** (0.61 m, 2 ft) decides how far `VSNAP` may move a vertex. The zoom does not change it.

Checkpoints that the engine calculated are drawn smaller than survey points, and an endpoint near them goes first.

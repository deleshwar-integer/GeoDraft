# Cul-de-sac tool

Open a run, go to **Edit**, and choose **Cul-de-sac**.

1. Click the terminal segment of the upper road edge and then the lower road edge.
2. Click three spaced points on the round bulb boundary: upper side, far end, lower side.
3. Review the blue preview. Leave **Bulb radius** blank to use the three-point fit, or enter a radius in feet. **Entry / exit radius** controls the two tangent reverse curves (default 15 ft).
4. Choose **Apply cul-de-sac**. The two source ends are trimmed or extended; a connected bulb polyline is inserted. Source lines keep their existing layers and properties. The connector uses their layer when both match, or Observed road edges when they differ.
5. Repeat on the outer pair of source edges to create the second outline independently.

**Undo last pick** changes the last bulb point or edge selection. Escape cancels without applying. Applied geometry participates in the existing undo/redo, browser save and manual DXF export flow.

The generated connector comprises an entry arc, a major circular bulb arc and an exit arc. The bulb arc is split into two native CAD arc segments for export. All three joins are tangent. Preview samples are preserved in arc metadata so DXF export reconstructs curved LWPOLYLINE segments.

This version supports approximately parallel approaches (within about 18 degrees). Non-terminal picks, collinear bulb points, insufficient approach length, and bulbs narrower than the approach are rejected. It does not automatically interpret satellite imagery or infer an outer offset. Feet in the controls are international feet; export follows the selected CAD drawing unit.

The accompanying image is a workflow diagram, not a screenshot of a live run.


## Adjust an existing cul-de-sac

Select the bulb connector, then choose **Edit cul-de-sac**. The button is also available immediately after creating a bulb.

- Drag a blue square on the circular bulb to refit its shape. A point drag switches the bulb radius to the three-point fit.
- Drag the orange centre handle to move the bulb while the source road approaches stay fixed.
- Set the bulb radius, entry radius and exit radius independently in feet. A blank exit radius follows the entry radius.
- Set **Centre adjustment step** (default 0.5 ft), then use West, East, North or South for precise alignment.
- Choose **Update cul-de-sac** to replace the existing connector and adjust both linked source endpoints in one undoable edit.
- **Cancel changes** or Escape discards the preview.

The construction recipe is stored with the draft and survives browser save/restore. Earlier cul-de-sacs with intact arc metadata and source links can also be reopened. If the bulb or its linked road edges have been edited separately, the tool refuses to overwrite those changes; create a new fit using the current edges.

The blue drag handles remain available if a temporarily invalid fit is created, so the shape can be corrected. Apply/Update stays disabled until the tangent geometry is valid.

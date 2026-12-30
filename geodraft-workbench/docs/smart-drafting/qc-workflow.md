# Manual QC workflow

For the engineer who reviews a run before the DXF goes out.

## 1. Open the run

1. On **Extract**, finish an extraction or open a saved run by its ID.
2. Go to **Drafting**. While the mouse is off the map, the lower right corner shows the CRS and unit of the drawing, such as `EPSG:3435 · US survey foot`. Over the map it shows X and Y; click them for latitude and longitude.
3. If it says "Drawing coordinates not verified", X and Y are hidden and absolute X,Y input is refused. Latitude and longitude still work. Find out why before you type coordinates from a drawing.

## 2. Choose how much help you want

| Mode | What happens |
| --- | --- |
| Manual | You draw and edit. Checks run only when you ask. |
| Assist | The surroundings of each edit are checked afterwards, and you decide on every suggestion. This is the mode at the start. |
| Batch | Whole runs are checked in the background. The result is a CSV report. Nothing is changed. |
| Automatic | Corrects only the problems you tick, when you press the button, as one undo step. It switches off when the page reloads. |

The DA boundary layer is locked at the start. Unlock it in the layer list if you have to edit it.

## 3. Add references, if you have them

On the **References** tab, add survey coordinates, GeoJSON or a GeoPackage. State what it is and its horizontal accuracy, and confirm that you may use it.

| Grade | When | What it may do |
| --- | --- | --- |
| Verified | Survey with a stated accuracy of 0.30 m or better | Suggest corrections |
| Usable | Other data with a stated accuracy of 0.30 m or better | Suggest corrections |
| Weak | No stated accuracy, or worse than 0.30 m. Imagery also when a pixel is larger than 0.35 m, or much of the edge is hidden | Show a difference for you to look at. It never moves geometry |
| Rejected | The provider's terms do not allow measuring from it | Nothing |

A sharp picture is not an accurate one, so image clarity never raises a grade. No reference can change a width that was measured in the field.

## 4. Check the drawing

1. Open the **Checks** tab and press **Check the view**, **Whole drawing** or **Selection**. Checking changes nothing.
2. Work from high to low. Choose a problem type to see one kind at a time.
3. Click a finding. The map goes there and shows the suggestion: green is after, dashed red is before.
4. Read the detail: verified width, sideways move, width change, fixed anchors, evidence and reason.

## 5. Decide

| Button | Use it when |
| --- | --- |
| **Accept** | The suggestion is right. It becomes one undo step. |
| **Adjust** | It is nearly right. It is applied and you finish it with the grips. |
| **Reject** | It is wrong, or the drawing is right as it is. Add a note if the reason may help others. It stays rejected when the problem is found again. |
| **Accept these … in one step** | You have looked at one problem type and all the suggestions shown are right. |

"Review by hand" means that the data gives no safe correction. Examples are a hidden curb, a junction with another width, or two road ends that are close without proof that they meet. Look at the site, a plan or a survey, then correct it with the commands.

"Out of date" means that the line changed after the check. Check it again before you decide.

## 6. Correct by hand

| Situation | Command |
| --- | --- |
| One vertex is wrong | Drag its grip, or `VSNAP` |
| A few neighbouring vertices are wrong | `DEFORM` |
| The width is right, the road is in the wrong place | `PAIRSHIFT` |
| A corner needs a curve with a known radius | `FILLET` |
| A curve was traced by hand and is bumpy | `CURVEFIT` |
| Ends do not meet, or run too far | `EXTEND`, `TRIM`, `JOIN` |
| A vertex must not move again | `LOCKVERTEX` |

Moving one edge of a road with a verified width is refused when it makes the width worse. Use `PAIRSHIFT`, which moves both edges and the centreline and keeps the width.

## 7. Compare and verify

1. Press **Compare** to show the extracted lines under your edits.
2. Measure the places that matter with `DIST`.
3. On the **Verify** tab, press **Check the DXF**. It writes the DXF in memory, opens it again and compares every line. It must say "The DXF holds the drawing."

## 8. Export

Go to **Export** and save the DXF or the CAD package. It holds parcels, the DA boundary, ROW, BOC and EOP lines with their measurements, and the lines and dimensions you drew. Tick **Include all other layers** if you need edited buildings, modeled edges or centerlines too. The package lists what was left out.

## Before you sign off

- [ ] No open high findings, or a note on why each one stays
- [ ] Every "Review by hand" finding looked at
- [ ] Widths measured at the field survey points
- [ ] DXF check passed after the last edit
- [ ] Positions compared with survey control, if the job needs a stated accuracy. The tool does not do this for you.

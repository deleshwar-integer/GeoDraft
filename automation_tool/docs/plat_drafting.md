# Plat drafting with field comparison

The workflow has two passes. Scan keeps the original PDF evidence and normalizes
the field layer. Draft uses an explicit human review of the measurements, feature
associations and source positions. The OCR output contains candidate numbers and
word boxes. Candidate records include normalized page boxes and textual hints
such as radius or setback. A numeric candidate is not an approved engineering
dimension, and the workflow still requires a reviewer to associate callouts
with their actual edges and axes.

In the workbench, select the field GeoPackage and its measurement unit, then
choose **Scan and preview road lines**. The GeoPackage alone is enough: the
upload shows the field points and the estimated ROW and BOC edges, and it can
drive the main extraction below. The workbench no longer has a plat PDF upload
box, because the PDF reading step is not dependable enough to be a required
input. The OCR and Claude PDF readers are still in the code base and still run
from the command line (see below) or when PDFs are sent to the upload API
together with the GeoPackage. In that case the workbench also shows page
evidence and a side-by-side PDF and GeoPackage comparison.

To include the survey in the main extraction, choose **Entire upload** or a road
under **Select a location**. This fills a proposed DA and displays WGS84
coordinates sourced from the field observations. Use the automatic CAD CRS or
select one to match an existing drawing, then choose **Run OpenStreetMap** or
**Run Overture**.
The extracted centerlines for the selected source locate the width-based
previews. The result includes separate ROW, BOC and EOC layers wherever data
supports them, field points, a direct DXF download and the AutoCAD package.
Check the coverage report for unmatched or out-of-DA field records.
Select a suggested location to define the DA.

Reviewed geometry cites PDF evidence, so it is built with the command-line
`draft` command below, or by sending the reviewed JSON and the PDFs it cites to
the upload API. The workbench form no longer has a reviewed JSON box. The main
extraction can include the reviewed map edges when survey controls and geometry
checks pass.

For the command-line workflow, run these commands from the project directory,
using the project Python.
The supplied input paths are examples. The output directory must be new.

    python -m engine.plat.draft scan --field observations.gpkg --field-unit ft --output output/plat-scan
    python -m engine.plat.draft scan --pdf "sheet A.pdf" "sheet B.pdf" --field observations.gpkg --field-unit ft --output output/plat-scan-with-pdfs
    python -m engine.plat.draft draft --pdf "sheet A.pdf" "sheet B.pdf" --field observations.gpkg --field-unit ft --review review.json --output output/plat-draft

Scan uses Windows PowerShell and the installed Windows OCR language. Each page
has a PNG preview and a list of OCR lines with pixel word boxes. Check the PNG
against the candidate before approving a value. A PDF that fails is recorded in
the output with an error and the command returns nonzero. For a field package
with multiple layers, pass the layer name with --layer. Supply --field-columns
with a JSON object mapping canonical keys to actual column names when the source
uses a different schema. The default keys are road, direction, plat, row_width,
boc_width, boc_offset and eoc_width. Provide the field unit explicitly as m,
ft (international foot) or us-ft (US survey foot).

## Claude PDF reader

Run `uv sync` and set `ANTHROPIC_API_KEY` in the project's ignored
`.env` file or process environment. `ANTHROPIC_MODEL` optionally overrides
`claude-sonnet-4-6`. Add `--reader claude` to the scan command, or send
`reader=claude` with the PDFs to the upload API. Claude receives only rendered
PDF page images. The GeoPackage stays local.

Download **Claude measurements and local drawing geometry** for the structured
results. Each PDF and page retains a preview, notes, and features with road,
edge, location, and curve ID where visible. Measurements include their printed
labels, units and page evidence boxes. Each feature's `drawing` has calculated
values, missing inputs, conflicts, and a `local_edge` when geometry can be built.
Distances in `drawing` use its `unit`. The model instructions are in
`engine/plat/prompts/reader.txt`.

To use a local edge in the reviewed draft, verify its sources, identify the
corresponding ROW/BOC/EOC edge, and transform it into the shared local grid.
For arcs, the example geometry starts at the origin with an eastbound tangent.
Use the actual start position and tangent direction to place it. Add reviewed
survey control to show the geometry on the map.

## Review input

Copy review_template.json from scan into a working review file. Fill the keys
below using the original sheets and confirmed field reference locations.

| Object | Fields and meaning |
| --- | --- |
| Review | unit, width_tolerance in that unit, sections, joins, optional placement |
| Section | id, road, optional aliases, field_fids explicitly matched to the section, optional row_width, edges and cross_sections |
| ROW width | value in the review unit and evidence |
| Evidence | pdf_sha256 from plat_candidates.json, 1-based page, label as printed, box as normalized [left, top, right, bottom] within the PNG |
| Straight edge | id, feature ROW, geometry line, evidence, start and end in one common local drafting grid. A start, length and bearing_deg clockwise from grid north can replace the end. |
| Circular edge | id, feature ROW, geometry arc, evidence, center, start, radius, dimension_tolerance and signed sweep_deg. Alternatively provide arc_length with turn cw or ccw. An optional end adds a closure check. |
| Tangent arc | id, feature ROW, geometry tangent_arc, evidence, radius and tangents as three points ordered inbound, intersection, outbound |
| Width check | left and right points in the local grid, edges as their edge IDs in the same order, tolerance |
| Join | edges as two edge IDs, ends as two endpoint indices of 0 or 1, tolerance. Arc endpoints follow CAD counterclockwise order. |
| Placement | projected crs using the review unit, tolerance, points each with id, role fit or check, local and grid coordinates. Use surveyed points and reserve independent check points. |

Each section retains its source and can be joined to sections from any supplied
sheet. Use a common local coordinate frame before joining. Review width changes,
overlapping coverage and amended plats as separate sections where appropriate.
Omit a field ID from a section until its location and applicability are clear.
Width agreement alone supplies no position control.

A draft with reviewed edges produces a DXF with true arcs, radius labels and
reviewed width dimensions. A local draft has no map placement. Successful
control fitting adds ROW to map.geojson. Fit residuals and independent check
residuals are recorded separately. Conflicting controls fall back to a local draft.
GeoPackage points appear on the map as observations with unknown coordinate
roles. Continuous BOC or EOC cannot be recovered from point widths alone.
All CAD exports are marked preliminary.

The review directory contains plat_records.json, field_observations.json,
comparison.json, validation.json and map.geojson. Inspect unmatched and
unassigned records and all QC flags before relying on a drawing.

## Parcel-aligned corridor

Parcels come from surveyed coordinates and are treated as correct. When a run has parcels, each road's whole plat
corridor (ROW, BOC, EOC, BOC centerline, BOC midpoints and width dimensions) is moved by one rigid shift and small
rotation so its ROW lands on the parcel frontage line, before junction cleanup and corner arcs. A rigid move keeps
every width and length, so imported measurements are unchanged. A road is left in place when its parcels are too
far (more than 6 m), the move would exceed 4 m or 1 degree, or no rigid move improves the fit (parcels and ROW of
different widths). The result per road is saved as `parcel_row_shift` in the run report. The parcel cleanup then
runs against the moved ROW. [Corridor shift](../engine/plat/parcel_shift.py)

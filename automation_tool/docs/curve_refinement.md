# Image-guided curb arc refinement POC

## Repository analysis and integration

| Existing stage | Implementation | POC integration |
| --- | --- | --- |
| Road extraction and centerlines | `main.py` collects OSM ways and Overture supplements. `engine/roads/network.py` also exposes graph nodes and physical street counts. `engine/engineering/layers.py` assembles the clipped engineering centerlines. | Reads the saved `road_centerlines.geojson`. |
| Widths and straight road edges | `engine/roads/width.py` resolves widths. `engine/roads/geometry.py` offsets the centerlines and clips the results. Plat-assisted BOC edges come from `engine/plat/run.py` and `engine/plat/corners.py`. | Checks the tangent supports against saved `plat_boc_edges.geojson`. |
| Junctions | `engine/roads/junction.py` produces preliminary polygon patches for at-grade centerline intersections. The OSM graph intersections describe physical street counts. | Classifies saved at-grade centerline intersections by distinct approach directions. Supports T and four-way layouts in the metric engineering grid. |
| Generated curves | `engine/plat/corners.py` generates BOC corner fillets and road-end caps from merged corridor outlines. `engine/roads/curve_review.py` also supports separately authored review arcs. Standard DA-only output has junction patches and offset linework. | Reads the saved generated `plat_corner_arcs.geojson`. Verifies matching straight BOC supports and a nearby, unambiguous junction. Standard DA-only runs can report zero eligible arcs. |
| Imagery | `engine/road_detail/imagery.py` handles orthophoto windows and affine transforms. Existing map basemaps serve visual inspection. | Shows a USGS NAIP overview as soon as the DA is confirmed and retrieves local junction crops after the draft finishes. The Rasterio window reader also accepts a permitted GeoTIFF override. |
| Map and layers | `engine/visualization/preview.py` builds the saved Folium map. `web/index.html` hosts the local Leaflet Workbench. | Adds an independent review map with five toggleable overlays and the matching local orthophoto patch. |
| CRS, base point and DXF | `engine/cad/crs.py` selects the engineering and CAD transforms, drawing units, and insertion values. `engine/cad/drafting.py` writes DXF and the saved georeference metadata. | Fits in the saved metre CRS and maps results to WGS84. The approved export reads the saved DXF and applies the saved PROJ pipeline, unit scale and offset. It adds native ARCs to `IMAGE_CURVES_APPROVED` in a new drawing. |

The POC reads completed runs. The base run stays available for comparison and each export is a separate copy with both the original and approved arc layers. Approvals stay in the current browser and are included in the downloaded QC JSON. Use the batch report and a decision object for scripted export.

## Workbench

Open the original plat-assisted base drawing and select **Run Stage 2**. The Workbench finds authorized imagery and processes BOC alignment and then curb returns automatically. A corrected BOC must have validated tangent approaches before the arc fitter proposes a curve. **Show corrected layout** switches the drawing layers on the Stage 1 map.

Use the Stage 2 report to inspect imagery sources, unresolved evidence and the changes shown in the comparison. The original DXF and the automatically generated comparison DXF are separate downloads. Source setup and controlled benchmark details are documented in [high-resolution imagery reference](imagery_reference.md).

## CLI

```powershell
.venv/Scripts/python.exe -m engine.curve_refinement refine --run output/web_runs/YOUR_RUN_ID --imagery path/to/orthophoto.tif --allow-imagery-analysis --output output/curve_qc.json
.venv/Scripts/python.exe -m engine.curve_refinement export --run output/web_runs/YOUR_RUN_ID --report output/curve_qc.json --decisions path/to/review_decisions.json --output output/curve_review.dxf
.venv/Scripts/python.exe -m engine.curve_refinement benchmark --report output/curve_qc.json --references path/to/reviewed_references.json --output output/curve_benchmark.json
.venv/Scripts/python.exe -m pytest tests/curve_refinement/test_curve_refinement.py
```

Supply a new output filename each time. An example decisions file:

```json
{
  "BOC_12": {"action": "accepted"},
  "BOC_18": {"action": "rejected"},
  "BOC_31": {"action": "accepted", "manual_radius_m": 8.5},
  "BOC_32": {"action": "restored"}
}
```

For the benchmark command, map each reviewed curve ID to an object containing a WGS84 LineString under `geometry` and optional `radius_m`, `stratum`, `manual_seconds` and `assisted_seconds`. The JSON records symmetric sampled line RMSE in the engineering CRS, improvement across all reviewed candidates, worsening among suggestions, optional radius errors and paired review-time savings. Use an independent reference set and record the basis for each reference geometry.

## Processing and limits

Rasterio/GDAL read local windows and masks. OpenCV normalizes RGB values, computes grayscale and LAB representations, applies Gaussian smoothing and optional CLAHE, and extracts Sobel gradients and Canny contours. The detector samples the original arc normals, scores compatible crossings within each contour, and favors connected runs with consistent offsets, gradient directions and color contrast. Close competing contours are sent to manual review.

SciPy fits a bounded one-parameter fillet with soft-L1 loss. Scaling the arc about the intersection of its supporting straight lines changes radius, center and tangent positions while preserving the two line alignments. NumPy computes point-to-arc errors and Shapely checks displacement, geometry, boundary containment and crossings with saved linework. Default limits are experimental. The radius range is intersected with the available tangent reach and permitted radius and displacement changes. The residual threshold and sampling density also depend on image resolution. Use `--config` with a JSON object to override fields in `Config`. For example:

```json
{"search_buffer_m": 4.0, "max_gsd_m": 0.65, "min_coverage": 0.55, "clahe": false, "active_contour": true}
```

The optional scikit-image active contour starts at the original arc, fixes its endpoints and uses the gradient image. The report compares a validated circular fit to this contour with the direct fit. Only the direct fit supplies image suggestions for approval. Weak or non-circular candidates can be reviewed manually. Confidence is a heuristic that combines coverage, contrast, point consistency, fit and geometry checks.

## Measured pilot

The saved Illinois run had 35 existing BOC arcs. The POC eligible set comprised 20 T-junction and 8 four-way corners at 12 junctions. The pilot used 12 local natural-color USGS National Map NAIP windows, 25,323 pixels total, from the 9 August 2019 USDA capture at 0.60 m/px. The source service allows image analysis. [USGS NAIP service](https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPImagery/ImageServer) · [USGS NAIP archive and use terms](https://www.usgs.gov/centers/eros/science/usgs-eros-archive-aerial-photography-national-agriculture-imagery-program-naip)

| Outcome | Result |
| --- | ---: |
| Suggested | 6 of 28 |
| Retained | 3 of 28 |
| Failed to find enough continuous boundary evidence | 11 of 28 |
| Uncertain after fitting | 8 of 28 |
| Median RMSE to the same detected boundary points, for the six suggestions | 1.21 m before, 0.47 m after |
| Median detected coverage, for the six suggestions | 76% |
| Median local processing time per eligible curve | 0.012 s |
| Total elapsed processing including candidate loading, excluding imagery acquisition | 0.50 s |
| Experimental active contours with a geometry-valid circular fit | 2 of 28 |

The separate synthetic raster test used a known 5.00 m reference and a 3.00 m original. It returned 4.987 m, with RMSE to detected points of 0.687 m before and 0.024 m after. A separate seeded noisy-point test included an outlier and verified tangency to both saved edges. Tests also cover invalid crossings, grade separation, missing imagery, the Workbench HTTP flow, and native CAD export with the original DXF byte-for-byte intact.

Local pilot artifacts are saved under `output/curve_refinement_pilot/`, including `illinois_qc_final.json` and `illinois_before_after.png`. The pilot measures agreement with the detected edges. It has no engineer-reviewed ground truth or timed engineer sessions, so real-world geometry improvement, incorrect-refinement rate and drafting time saved are unmeasured. Evaluate the next 30–50 corners with independently reviewed reference geometry and paired timing. Include shadow, vegetation, obscured curb, coarse resolution and non-circular samples, then use the benchmark command to compare errors.

The current detector can confuse similar-looking edges when shadows, vehicles, paint or vegetation are close to the curb. It depends on the quality of the original corridor alignment and orthophoto georeferencing. The manual workflow can vary radius within the confirmed fixed supports. Free translations, spline proposals and trimming or extending the base road edges are outside this POC.

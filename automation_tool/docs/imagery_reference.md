# High-resolution imagery reference and BOC alignment

## Repository integration

The base draft keeps the existing GPKG field reader, road-name/station matching, OSM or Overture geometry, projected engineering CRS, and AutoCAD base point. The plat preview creates BOC and ROW offsets independently from GPKG widths. The imagery reference engine begins with the saved BOC pair and midpoint geometry. A reviewed section is inserted before the existing junction cleanup, BOC arc construction, and CAD export. This keeps the original run available and leaves ROW, EOC, surveyed BOC, and original field coordinates in their existing positions.

The current Workbench supports the existing GPKG field-point upload and GeoJSON, drawn, or georeferenced-image boundaries. GPX is outside the available import formats for this workflow.

The legacy Illinois whole-road pilot found paired edge evidence at 13–17 of 18 stations for several inconclusive roads. West Wadsworth had 15 paired stations, of which five supported the same whole-road shift. Eight other roads also lacked evidence for a consistent whole-road shift. West Jody Lane was within the imagery tolerance. The new workflow optimizes connected local intervals with a transition back to the original alignment and reports gaps separately.

## Run the Workbench

Install the project dependencies and `requirements-curve-refinement.txt`, then run `.venv/Scripts/python.exe server.py --port 8000`. Complete a plat-assisted base drawing or open the saved Illinois run with `?cad-run=5cf289b4e59bade47d9800d08ef00b2a`.

1. **Stage 1** generates the base drawing from the DA and GPKG measurements.
2. **Run Stage 2** selects authorized imagery, reads native road strips, tracks both curb boundaries, and rebuilds validated fixed-width BOC sections before checking the curb returns. Progress shows the active source and checked windows. When display rights allow, the detection report shows the latest native-derived road strip.

Use **Show corrected layout** to alternate between Stage 1 and Stage 2 on the existing map. The camera and selected basemap stay in place, including the Google Satellite visual reference when already selected. The detection report records evidence coverage, unresolved sections and processing sources. When there are validated changes, a separate comparison DXF is available below the map.

### Google Satellite pixel comparison

**Compare Google Satellite and processing imagery** shows the yellow native-imagery window beside its processing crop. Turning on **Capture the Google Satellite view of the yellow box** also stitches the Google tiles that the zoomed map shows (zoom 20, falling back to 19 and 18) onto the yellow box's own north-up grid. The NAIP and Google images therefore cover the same extent pixel for pixel. The server captures them rather than the browser, so the sandboxed map frame, device pixel ratio and linework overlays cannot change what is compared.

The panel then lists:

- **Offset**: Google minus NAIP, east and north, from phase correlation of band-passed luminance at NAIP's effective resolution.
- **Edge correlation and edge agreement** (F1 within `max(0.30 m, 0.5 × GSD)`), as captured and after the measured offset is removed.
- **An edge-overlap image** (cyan processing only, orange Google only, white both) and a blend slider.

The verdict is `aligned`, `offset` (up to 3 m), `large_offset`, or `inconclusive`. A shift is reported only when removing it raises the edge correlation by at least 0.08 and the aligned images correlate at 0.35 or better, so unrelated or sparse windows read `inconclusive`. These thresholds are heuristics set on synthetic scenes. Check them against a few windows you know before relying on them. An offset says the two sources disagree, not which one is right. Ground accuracy still needs survey control.

Google imagery is used for this comparison only. It stays in temporary memory (a bounded per-job cache), is never passed to curb tracking, and is never written to the corrected layout, report or DXF. The request needs `X-Imagery-Permission: analyze`, which the checkbox sends. Turning it on records the operator's confirmation that their Google Maps Platform terms allow analysing this imagery, so confirm that before using it. Each captured window fetches about 4 to 25 Map Tiles API tiles, one capture at a time.

The grid is calculated from the saved DA in the original engineering CRS. Native road windows keep their affine, CRS, estimated GSD, acquisition metadata, mask coverage, source, and permission flags. LAB contrast, Scharr gradients, Canny and texture guide continuous paired edge tracking. The optimizer groups evidence across overlaps, uses the existing modeled BOC width, and tapers unsupported spans into the original lines.

### Width mismatch, balanced placement and the Stage 2 key

The supplied BOC width is authoritative: Stage 2 never replaces it with a width measured from imagery. Real roads often differ from a recorded width by a metre or more, though, and requiring the visible curbs to match it within `max(0.24 m, 1.15 × GSD)` rejected the real road edges while accepting shadow edges that happened to fit. Stage 2 therefore accepts two credible curb edges whose spacing differs from the supplied width by up to the **Allowed width mismatch**. It defaults to 2.0 m and sits beside **Run Stage 2**. A value of 0 restores exact-width pairing, and the largest accepted value is 4 m. Stage 2 then moves both BOC lines together by the midpoint of the two visible edges, so the supplied width is preserved exactly and the CAD check (width error of 1 mm or less) still applies.

- **Balanced sections need review.** When the supplied width is narrower than the visible corridor, each line lands about half the gap inside the visible edge. These sections carry `evidence_class: width_mismatch_balanced` and `qc_state: review_required`, and they are drawn in amber. Sections where both curbs matched the supplied width are `direct` and `supported`, and they are drawn in green.
- **A width prior removes false pairs.** The tracker estimates the visible-minus-supplied gap that most stations in a window share and penalizes pairs that depart from it, so a shadow edge at exactly the supplied width cannot outrank the real corridor.
- **Short hidden stretches are bridged.** Trees or shadow that hide up to 12 m do not split a section when the shifts on both sides agree within 0.6 m. Junction and approach geometry is never bridged. Bridged lengths are reported as `inferred_gaps_m`.
- **Aligned stretches are not moved.** Where the fitted shift stays within `max(0.15 m, 0.5 × GSD)`, the section is reported under `retained_aligned` and keeps its original line.
- **The map has a key.** Blue is retained Stage 1 geometry, thick green a direct change, thick amber a balanced change for review, and grey dashed the original position of a changed section. The report's `summary.notes` states in plain language what moved and why the rest stayed unproven.

The 2.0 m default is an engineering choice that still needs confirmation, and values above 2 m are experimental. When a run shows no change, [Reading the Stage 2 map](road_pixel_detection.md#reading-the-stage-2-map) and [If Stage 2 shows no change](road_pixel_detection.md#if-stage-2-shows-no-change) explain the station counts in the report.

## Source catalog

Use exportable georeferenced orthophotos from a county or state, a licensed commercial provider such as Nearmap, or a user-supplied source. Cloud account access uses approved offline GeoTIFF exports. Direct authenticated commercial-provider endpoints are outside this POC. Public USGS NAIP is retrieved per native window as a lower-resolution fallback. The existing Google Satellite visual reference uses its separate display flow.

For registered local sources, point the `GIS_ORTHOPHOTO_CATALOG` environment variable to a JSON file. Paths may be relative to the manifest. Provide the sources' supplied acquisition and accuracy metadata where available. Each source must permit acquisition, processing, and derivative geometry. The display permission controls imagery and strip rendering. Source pixels and strip images are temporary session data, while authorized geometry and QC metadata can be saved with a review.

```json
[
  {
    "path": "county_orthophoto.tif",
    "kind": "county",
    "label": "County natural-color orthophoto",
    "acquisition_date": "2025-03-20",
    "positional_accuracy_m": 0.18,
    "permissions": {
      "acquisition": true,
      "visualization": true,
      "processing": true,
      "derivatives": true,
      "persistent_cache": false
    }
  }
]
```

Optional independent `ground_controls` entries contain `pixel_col_row` with zero-based raster pixel-center indices and surveyed `lon_lat` in WGS84. The check compares those anchors in the engineering CRS and rejects imagery above `registration_tolerance_m` if supplied, defaulting to 0.30 m. This check preserves the original imagery georeferencing. Without controls, the QC report lists source positioning accuracy as declared or unverified.

## Benchmark

```powershell
.venv/Scripts/python.exe -m engine.imagery_reference.benchmark --run PATH_TO_SAVED_RUN --high authorized_high.tif --coarse authorized_coarse.tif --references reviewed_stations.json --tolerance-m 0.25 --allow-imagery-analysis --output output/boc_benchmark.json
```

A reference JSON contains `stations` entries with `road_id`, zero-based `axis_part` if needed, `station_m` along the saved engineering alignment, and surveyed or engineer-reviewed signed lateral `offset_m`. Use the positive normal on the left of the saved axis direction. The baseline is zero displacement. A station with no supported correction retains the baseline when calculating error. Optional `review_measurements` can record engineer acceptance and times. For curb-return reference scoring, use the separate curve benchmark documented in [curve refinement](curve_refinement.md).

The controlled test used a 90 m straight axis with a smoothly varying lateral shift, a lane-stripe distraction, an occlusion, and known station truth. It scored 177 stations at a 0.25 m **fixture-only** tolerance on 0.12 m/px and 0.60 m/px data.

| Method | Mean lateral error | 95th percentile | Station evidence availability |
| --- | ---: | ---: | ---: |
| A. Existing cross-sections at NAIP-like resolution | 0.353 m | 1.130 m | 0.0% |
| B. Existing local edge detector at high resolution | 0.353 m | 1.130 m | 0.0% |
| C. Road unwrapping and independent edge selection | 0.170 m | 1.030 m | 65.0% |
| D. Road unwrapping and paired boundary tracking | 0.013 m | 0.040 m | 84.7% |
| E. Paired tracking and fixed-width local alignment | 0.043 m | 0.149 m | 68.4% within proposed intervals |

Method D measures the detected reference position. Method E measures the production proposal after smoothing, retaining unverified spans, and tapering into the original geometry. That distinction accounts for differences in their fixture results.

There is no engineer-approved positional tolerance, independently surveyed high-resolution Illinois reference set, or paired manual workflow timing in the workspace. The controlled results establish numerical behavior for the test case. Real-world acceptance, incorrect correction rate, survey accuracy, and the 80% manual-effort target remain to be measured.

## Stage 2 native subpixel experiment

**Approach 1** remains the default. For the fallback experiment, choose **Approach 2 experiment – Classical native subpixel fallback**, open **Refinement settings**, and run Stage 2 once. The choices are None (the existing baseline), Quadratic interpolation, Ramp-based Zernike moments, Partial-area effect, Hybrid Zernike + PAE, and Adaptive algorithm selection. The disagreement limit defaults to 0.65 native pixels, minimum contrast to 10 on the OpenCV LAB scale, and maximum refinement displacement to 2 native pixels. Diagnostics include per-algorithm estimates when enabled. Native crop previews use display-authorized imagery in temporary memory and can expire. Geographic evidence and station diagnostics remain available with the job.

### Pipeline review

Stage 1 uses field measurements and reference roads to generate independent BOC, ROW, and other recorded geometry in the engineering CRS. Stage 2 reads authorized native raster windows and unwraps each modeled road corridor for LAB contrast, Scharr, Canny, texture and orientation scoring. The existing detector already interpolates the peak of its **unwrapped candidate score**. The new refinement operates on the original pixel grid after that detector proposes a candidate and before paired tracking compares widths. The road station, left/right sign, 3.5 m search/shift bounds, width tolerance `max(0.24 m, 1.15 × GSD)`, dynamic programming, seven observations over at least 6 m, and 2.5 m maximum evidence gap remain in the existing pipeline.

The native patch uses its actual cropped affine transform and CRS. Raster coordinates are zero-based fractional column/row pixel centers. Mapping to the engineering CRS adds the corner-to-center half-pixel once, applies the affine, and transforms with PyProj. The optimizer still fits along the signed road normal, leaves unsupported spans at their original positions, and validates reconstructed width to 1 mm. The CAD rebuild repositions modeled BOC geometry and dimensions in a separate draft. The existing curve eligibility check requires reviewed BOC evidence at both tangent approaches. Supported native curve observations feed the existing fit, circularity checks, tangency validation, and comparison DXF export.

### Native estimators

- **Quadratic** samples a signed native-resolution profile and checks three adjacent profiles for an aligned, isolated, resolvable peak. Its uncertainty is a heuristic in native pixels.
- **Zernike** integrates the two moment kernels over pixel cells inside a 5 × 5 inscribed disk and inverts the order-one/order-two ramp moment ratio using equation 41. The assumed 0.9 px ramp half-width is a POC point-spread assumption. The fit residual is measured in the local LAB contrast projection. [Renshaw and Christian](https://www.mdpi.com/2313-433x/6/5/33)
- **PAE** uses a new Python implementation because the repository had no reusable PAE code. It fits bright-area fractions of the same native pixel squares, using numerical integration and a bounded fit of a straight or locally parabolic boundary. It reports curvature on junction observations when the curved model substantially reduces the residual and the estimate is away from the fit bound. [Trujillo-Pino et al.](https://doi.org/10.1016/j.imavis.2012.10.005)
- **Hybrid** and **Adaptive** require two valid aligned estimates and check their disagreement both in native pixels and in projected metres. Hybrid selects the Zernike estimate after this check. Adaptive selects the PAE estimate when it has supported curvature or a materially lower normalized residual. The modes use no calibrated confidence weights. Agreement alone says nothing about geographic accuracy or whether the visible transition is back of curb.

### Model availability

| Model | Verified evidence | Inference gate |
| --- | --- | --- |
| PolyRoad | The paper describes direct ordered polyline prediction with point, direction and mask supervision. No original public code or executable checkpoint was located. | Blocked. [Paper](https://ieeexplore.ieee.org/document/10364754/) |
| UniVector | The separate research repository contains source and the ResNet-50 topological-boundary configuration. The validation loader uses three channels with ImageNet normalization and no active test resize. The manifest lists 506,113,336 bytes and SHA-256 `282761498e156245f4085baea938c3cca5583bab9155605a3a4eb7c5439ec561`. The repository describes external hosting, and a downloadable checkpoint URL was not located. The published license limits the grant to noncommercial research. Checkpoint and dataset rights for this deployment were unverified. | Blocked. The reference environment is Python 3.9, PyTorch 1.12, torchvision 0.13 and CUDA 11.3 with a compiled operator. [Repository](https://github.com/yyyyll0ss/UniVector) · [Weights](https://github.com/yyyyll0ss/UniVector/blob/main/WEIGHTS.md) · [License](https://github.com/yyyyll0ss/UniVector/blob/main/LICENSE) · [Loader](https://github.com/yyyyll0ss/UniVector/blob/main/datasets/coco_topo_boundary.py) |
| Enhanced-iCurb | The source repository lists GPL-3.0, four-channel Topo-boundary imagery, and a separate initial-vertex predictor for unlabeled imagery. The publisher's Google Drive link exposes a 2.1 GB checkpoint bundle. Bundle contents, checksums, checkpoint and input imagery terms, and real inference were unverified. | Blocked. The documented Docker runtime uses PyTorch 1.7 and CUDA 11.0. The Windows host reported Intel graphics only. WSL2 Ubuntu is installed and the Docker Linux daemon was stopped. [Repository](https://github.com/TonyXuQAQ/Topo-boundary) · [Checkpoint bundle](https://drive.google.com/file/d/1ijgnesWfvx5SfcuD68T5s8Lbr4ZclZ0R/view) · [Inference notes](https://github.com/TonyXuQAQ/Topo-boundary/tree/master/graph_based_baselines/Enhanced-iCurb) |

The model-independent Python contract records native pixels, mask, affine, CRS, resolution, preprocessing and prediction provenance. The model-dependent adapters, native model inference, raw model layer and model-guided benchmark remain gated on a genuine inference run with usable ordered vertices. The Workbench identifies this run as the classical fallback. The application environment uses its existing GIS dependencies.

### Controlled benchmark

The original 177 stations were repeated on the controlled 0.12 m/px fixture, using the same 0.25 m **fixture-only** tolerance and evaluating unsupported stations at their original offsets. The rerun reproduces the archived 0.353 m original mean error, 0.013 m paired mean error, 0.043 m fitted mean error, 0.149 m fitted 95th percentile and 68.4% of stations in proposal intervals. The synthetic junction tests a separate 5.0 m radius arc. All widths in the table were reconstructed with less than 0.000000001 m modeled width error.

| Mode | Paired mean (m) | Paired coverage | Fitted mean (m) | Fitted P95 (m) | Fitted time (s) | Synthetic curve radius error (m) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| A. Existing OpenCV | 0.0134 | 84.75% | 0.0425 | 0.1488 | 0.415 | 0.0130 |
| B. Quadratic | 0.0921 | 71.19% | 0.0472 | 0.1589 | 0.369 | Insufficient support |
| C. Zernike | 0.0200 | 84.18% | 0.0513 | 0.1615 | 0.390 | 0.0226 |
| D. PAE | 0.0225 | 83.05% | 0.0463 | 0.1496 | 0.899 | 0.0097 |
| E. Hybrid | 0.0284 | 83.05% | 0.0516 | 0.1634 | 0.883 | 0.0061 |
| F. Adaptive | 0.0227 | 83.05% | 0.0463 | 0.1496 | 0.888 | 0.0097 |

All modes had zero false paired acceptances under the fixture rule (accepted in an annotated occlusion or outside the 0.25 m tolerance) and 68.36% fitted proposal coverage. Every suggested synthetic arc passed the existing tangency validation. Hybrid's arc used 68.75% of candidate coverage, versus 100% for the classical arc. These results leave the baseline as the Workbench default.

For reviewed real-world stations, use the same input schema as the legacy benchmark. Optional `occluded` Boolean labels let the benchmark count accepted observations where the boundary is hidden.

```powershell
.venv/Scripts/python.exe -m engine.imagery_reference.refinement_benchmark --run PATH_TO_SAVED_RUN --imagery AUTHORIZED.tif --references REVIEWED_STATIONS.json --tolerance-m ENGINEER_APPROVED_TOLERANCE --allow-imagery-analysis --output output/stage2_refinement_results.json
```

Independent real-world BOC and curb-return references and an engineer-approved tolerance were unavailable. Precision, recall, true back-of-curb identification, real positional accuracy, and manual drafting time savings remain unmeasured. No automation or ground-accuracy target was inferred from this benchmark.

### Illinois replay and Workbench verification

The real imagery replay used the saved public 2019 NAIP mosaic at 0.60 m/px. It contains sparse junction windows. Of 77 planned windows across ten roads, 31 could be read. Paired support lengths for A–F were 21.54, 6.58, 15.57, 11.97, 13.77 and 13.77 m respectively, out of 6,548.67 m of eligible modeled corridor. No mode proposed a correction that passed the comparison checks. This is operational coverage evidence. There were no independent station labels with which to score real positional accuracy.

The Workbench was also tested on a separate copy of the saved Illinois draft using controlled 0.30 m/px imagery. The Adaptive mode produced one validated 87.40 m BOC section. The browser displayed the reference layers and native station crop, toggled the corrected drawing on the existing map, and downloaded the comparison DXF. The 52 recorded width labels, drawing units, and AutoCAD insertion point matched the Stage 1 draft, and its original DXF hash was unchanged. The separate controlled junction test exercised the existing tangent fitter with native curve observations.
